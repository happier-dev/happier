import { describe, expect, it, vi } from 'vitest';
import { PLUGIN_MANIFEST as channelsManifest } from '@happier-dev/plugins-channels/manifest';
import type { SessionOrganizationMoveInput } from '@happier-dev/protocol/actions/sessionOrganizationMoveAction';
import { treeRowId } from '@/components/sessions/shell/drop-resolution/treeRowId';

import type { PluginPage } from '@/components/plugins/pages/pluginPages';
import {
    hrefForDestinationRef,
    isCompactAppDestinationInvokable,
    isCompactAppDestinationVisible,
    resolveCompactAppDestinations,
    resolveDestinationRefFromHref,
} from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { createSessionFixture } from '@/dev/testkit';
import { buildSessionOrganizationProjection, buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization';
import { resolveNavigationPlacements } from '@/sync/domains/settings/navigationPlacement';

import {
    buildAppRailEntries,
    buildAppRailPlacementItems,
    resolveAppRailEntryColumn,
    resolveAppShellLocation,
    resolveAppRailBotDropDestinationKey,
} from './appRailModel';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

function page(
    localId: string,
    placement?: PluginPage['requestedPlacement'],
    rankHint?: number,
    extra: Partial<PluginPage> = {},
): PluginPage {
    return {
        ...extra,
        target: { kind: 'app' },
        visible: true,
        id: `plugin:acme.${localId}:${localId}`,
        pluginId: `acme.${localId}`,
        descriptorId: localId,
        localId,
        label: localId,
        icon: 'note',
        order: 10,
        disabledReason: null,
        ...(placement === undefined ? {} : { requestedPlacement: placement }),
        ...(rankHint === undefined ? {} : { rankHint }),
        placement: {} as PluginPage['placement'],
        routePath: `/plugins/acme.${localId}/${localId}`,
    } as PluginPage;
}

const SESSIONS_COLUMN = { kind: 'column', column: 'sessions' } as const;

function catalog(pages: readonly PluginPage[], externalSessions = true) {
    return resolveCompactAppDestinations({
        builtins: { externalSessions, search: true, inbox: true, workflows: true, friends: false, bots: true },
        pages,
    });
}

const ids = (entries: readonly { id: string }[]) => entries.map((entry) => entry.id);

describe('app rail model', () => {
    it('puts rail destinations in their region, and a column destination in its column instead of on the rail', () => {
        const rail = buildAppRailEntries(catalog([page('triage', undefined, 1), page('notes', SESSIONS_COLUMN), page('board', { kind: 'rail' }, 0)]));

        expect(ids(rail.app)).toEqual(['sessions', 'sessionsLibrary', 'browseExistingSessions', 'search', 'inbox', 'projects', 'workflows', 'bots', 'deployments', 'monitoring', 'boards', 'artifacts', 'reviews']);
        // Plugins anchors its region, then plugin pages by rank.
        expect(ids(rail.plugins)).toEqual(['plugins', 'plugin:acme.board:board', 'plugin:acme.triage:triage']);
        expect(ids(rail.account)).toEqual(['settings']);
        // The notes page belongs to the Sessions column, not the rail.
        expect(ids([...rail.app, ...rail.plugins, ...rail.account])).not.toContain('plugin:acme.notes:notes');
    });

    it('keeps a contextual plugin page off the rail until the person pins it, and lists it to pin (owner Q3)', () => {
        const entries = buildAppRailEntries(catalog([page('review'), page('board', { kind: 'rail' })]));
        const items = buildAppRailPlacementItems(entries, false);
        const placementOf = (id: string) => items.find(item => item.id === id)?.defaultPlacement;
        expect(placementOf('plugin:acme.review:review')).toBe('hidden');
        expect(placementOf('plugin:acme.board:board')).toBe('overflow');
        expect(ids(resolveNavigationPlacements(items).pinned)).not.toContain('plugin:acme.review:review');
        const pinned = resolveNavigationPlacements(items, { orderedIds: [], placements: { 'plugin:acme.review:review': 'pinned' } });
        expect(ids(pinned.pinned)).toContain('plugin:acme.review:review');
    });

    it('never offers a route-owned destination (an editor or flow page that needs its own context) in the customizer, and a saved pin of one stays inert', () => {
        const destinations = catalog([]);
        const routeOwned = destinations.filter(destination => !isCompactAppDestinationVisible(destination)).map(destination => destination.id);
        // The catalog's own fact (visibility hidden) decides this, not a list of names: Bot template is one of them.
        expect(routeOwned).toContain('bot-template');
        const items = buildAppRailPlacementItems(buildAppRailEntries(destinations), false);
        expect(ids(items).filter(id => routeOwned.includes(id))).toEqual([]);
        // A pin saved while it was offered must not put a context-less editor page on the rail or break the rest.
        const pinned = resolveNavigationPlacements(items, { orderedIds: ['bot-template'], placements: { 'bot-template': 'pinned', settings: 'pinned' } });
        expect(ids(pinned.pinned)).not.toContain('bot-template');
        expect(ids(pinned.pinned)).toContain('settings');
    });

    it('offers the Channels manifest destination in overflow by default and honors a saved placement', () => {
        const view = channelsManifest.contributes?.ui?.views?.find(candidate => candidate.container === 'appPage');
        if (!view) throw new Error('The Channels manifest must declare an app page');
        const id = `plugin:${channelsManifest.id}:${view.id}` as const;
        const channels = {
            ...page(view.id, view.placement),
            id,
            pluginId: channelsManifest.id,
            routePath: `/plugins/${channelsManifest.id}/${view.id}`,
        };
        const items = buildAppRailPlacementItems(buildAppRailEntries(catalog([channels])), false);
        expect(resolveNavigationPlacements(items).effectivePlacements[id]).toBe('overflow');

        for (const placement of ['pinned', 'hidden'] as const) {
            const saved = resolveNavigationPlacements(items, { orderedIds: [], placements: { [id]: placement } });
            expect(saved.effectivePlacements[id]).toBe(placement);
        }
    });

    it('pins only the work essentials, Settings and Account on a fresh rail; the rest waits in More (owner 2026-11-10)', () => {
        const entries = buildAppRailEntries(catalog([page('board', { kind: 'rail' })]));
        const items = buildAppRailPlacementItems(entries, true);
        const fresh = resolveNavigationPlacements(items);
        expect(ids(fresh.pinned)).toEqual(['sessions', 'search', 'inbox', 'projects', 'workflows',
            'app-rail-updates', 'settings', 'app-rail-account']);
        expect(ids(fresh.overflow)).toEqual(expect.arrayContaining(['bots', 'deployments', 'monitoring', 'boards', 'artifacts', 'plugins',
            'plugin:acme.board:board', 'app-rail-usage', 'app-rail-machines']));
        // Only defaults change: the person's own choice still wins.
        const customized = resolveNavigationPlacements(items, { orderedIds: [], placements: { bots: 'pinned', deployments: 'pinned', inbox: 'overflow' } });
        expect(ids(customized.pinned)).toContain('bots');
        expect(ids(customized.pinned)).toContain('deployments');
        expect(ids(customized.pinned)).not.toContain('inbox');
    });

    it('lists Machines once on the rail and in its customizer (its footer control), while the palette can open it', () => {
        const destinations = catalog([]);
        const entries = buildAppRailEntries(destinations);
        expect(ids([...entries.app, ...entries.plugins, ...entries.account])).not.toContain('machines');
        const items = buildAppRailPlacementItems(entries, false);
        expect(items.filter(item => item.id === 'machines' || item.id === 'app-rail-machines').map(item => item.id))
            .toEqual(['app-rail-machines']);
        // The command palette lists every visible, invokable destination: Machines is one (MPG-34).
        const machines = destinations.find(destination => destination.id === 'machines');
        expect(machines && isCompactAppDestinationVisible(machines) && isCompactAppDestinationInvokable(machines)).toBe(true);
        expect(machines?.routePath).toBe('/machines');
    });

    it('projects only explicit rail-pinned Bots, keeping demoted choices for re-promotion', () => {
        const bot = (id: string) => createSessionFixture({ id, metadata: { path: '/repo', host: 'host', bot: { kind: 'bot' } } });
        const regular = createSessionFixture({ id: 'ordinary' });
        const pin = (sessionId: string, sortKey: string, listPinned: boolean, railPinned: boolean) =>
            ({ sessionId, sortKey, pinnedAt: 1, listPinned, railPinned });
        const rows = [
            { serverId: 'home-a', session: bot('list-only'), pin: pin('list-only', 'a', true, false) },
            { serverId: 'home-a', session: regular, pin: pin('ordinary', 'b', true, true) },
            { serverId: 'home-a', session: bot('second'), pin: pin('second', 'd', true, true) },
            { serverId: 'home-a', session: bot('first'), pin: pin('first', 'c', false, true) },
            { serverId: 'home-b', session: bot('first'), pin: pin('first', 'a', false, true) },
        ];
        const botHomes = (entries: typeof rows) => [...new Set(entries.map(row => row.serverId))].map(serverId => {
            const homeRows = entries.filter(row => row.serverId === serverId);
            return { serverId,
                rowsBySessionId: Object.fromEntries(homeRows.map(row => [row.session.id, row.session])),
                organization: buildSessionOrganizationProjection({
                    schemaVersionByServerId: {}, snapshotVersionByServerId: {},
                    appearancesBySessionKey: {}, sessionAppearancesSupportedByServerId: {},
                    pinsBySessionKey: Object.fromEntries(homeRows.map(row => [buildSessionOrganizationSessionKey(serverId, row.session.id), row.pin])),
                    foldersByFolderKey: {}, folderAssignmentsBySessionKey: {}, tagsByTagKey: {}, tagAssignmentsBySessionKey: {},
                    attentionStandingsBySessionKey: {}, orderEntriesByScopeKey: {}, labelsByLabelKey: {},
                }, serverId),
            };
        });
        const entries = buildAppRailEntries(catalog([]), { botHomes: botHomes(rows) });
        expect(entries.app.filter(entry => entry.id === 'bots')).toHaveLength(1);
        expect(entries.bots.map(entry => [entry.serverId, entry.sessionId])).toEqual([
            ['home-a', 'first'], ['home-a', 'second'], ['home-b', 'first'],
        ]);
        const off = buildAppRailEntries(resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: true, inbox: true, workflows: true, friends: false, bots: false,
        } }), { botHomes: botHomes(rows) });
        expect(off.app.some(entry => entry.id === 'bots')).toBe(false);
        expect(off.bots).toEqual(entries.bots);
        const promoted = buildAppRailEntries(catalog([]), { botHomes: botHomes(rows.map(row => row.session.id === 'ordinary'
            ? { ...row, session: bot('ordinary') } : row)) });
        expect(promoted.bots.map(entry => entry.sessionId)).toContain('ordinary');
        // The membership record is untouched by demotion; projecting again restores its explicit choice.
        expect(buildAppRailEntries(catalog([]), { botHomes: botHomes(rows) }).bots).toEqual(entries.bots);
    });

    it('derives the open rail entry and the column beside the page from the one current destination', () => {
        const destinations = catalog([page('triage'), page('notes', SESSIONS_COLUMN)]);
        const at = (pathname: string) => {
            const location = resolveAppShellLocation(destinations, pathname);
            return [location.current?.id ?? null, location.railEntryId, location.column.kind === 'builtin' ? location.column.id : location.column.kind];
        };
        expect(at('/')).toEqual(['sessions', 'sessions', 'sessions']);
        expect(at('/session/abc')).toEqual(['sessions', 'sessions', 'sessions']);
        expect(at('/runs')).toEqual(['runs', 'runs', 'none']);
        expect(at('/new/pick/server')).toEqual([null, null, 'none']);
        // A column destination opens its page beside its column, with the column's owner open on the rail.
        expect(at('/plugins/acme.notes/notes/today')).toEqual(['plugin:acme.notes:notes', 'sessions', 'sessions']);
        // External sessions is a destination of its own since First Open (110418d508d).
        expect(at('/external/browse')).toEqual(['browseExistingSessions', 'browseExistingSessions', 'none']);
        expect(at('/inbox/approvals')).toEqual(['inbox', 'inbox', 'none']);
        // Projects stands its column beside every project page and the index.
        expect(at('/projects')).toEqual(['projects', 'projects', 'projects']);
        expect(at('/projects/ws-1/code')).toEqual(['projects', 'projects', 'projects']);
        // Services owns its whole subtree: a Check's page is a Services page, on a direct load too (G6A 11-18).
        expect(at('/projects/deployments')).toEqual(['deployments', 'deployments', 'services']);
        expect(at('/projects/deployments/check')).toEqual(['deployments', 'deployments', 'services']);
        expect(at('/deployments/source-1')).toEqual(['deployments', 'deployments', 'services']);
        // Workflows stands its column beside the library, the editor and every run (FIN 04 §3.1).
        expect(at('/workflows')).toEqual(['workflows', 'workflows', 'workflows']);
        expect(at('/workflows/runs/run-1')).toEqual(['workflows', 'workflows', 'workflows']);
        // What remains of the Automation pages opens inside Workflows, beside its column.
        expect(at('/automations/a-1')).toEqual(['workflows', 'workflows', 'workflows']);
        expect(at('/plugins')).toEqual(['plugins', 'plugins', 'plugins']);
        expect(at('/plugins/acme.tools')).toEqual(['plugins', 'plugins', 'plugins']);
        expect(at('/plugins/acme.triage/triage/pr/1')).toEqual(['plugin:acme.triage:triage', 'plugin:acme.triage:triage', 'none']);
        expect(at('/settings/appearance')).toEqual(['settings', 'settings', 'settings']);
        // The rail door of the Machines page: the machine list as its column, the Machines rail item open (R1).
        expect(at('/machines')).toEqual(['machines', 'machines', 'machines']);
        expect(at('/machines/m-1')).toEqual(['machines', 'machines', 'machines']);
        expect(at('/machines/m-1/doctor')).toEqual(['machines', 'machines', 'machines']);
        // The Settings door keeps the Settings column.
        expect(at('/settings/machines/m-1')).toEqual(['settings', 'settings', 'settings']);
        // A Home's console keeps the settings navigation beside its own.
        expect(at('/settings/home/srv%201/people/acc')).toEqual(['settings', 'settings', 'settings']);
        expect(at('/search')).toEqual(['search', 'search', 'none']);
        expect(at('/artifacts')).toEqual(['artifacts', 'artifacts', 'none']);
        expect(at('/artifacts/artifact-1')).toEqual(['artifacts', 'artifacts', 'none']);
    });

    it('selects the focused destination while the sidebar keeps its enclosing section', () => {
        const pluginPage = page('triage', { kind: 'rail' });
        const destinations = catalog([pluginPage, page('notes', SESSIONS_COLUMN)]);
        const focused = (pathname: string) => resolveAppShellLocation(destinations, '/', pathname);

        expect(focused(pluginPage.routePath)).toMatchObject({
            railEntryId: 'sessions',
            column: { kind: 'builtin', id: 'sessions' },
            selectedRailEntryId: pluginPage.id,
        });
        expect(focused('/artifacts/artifact-1').selectedRailEntryId).toBe('artifacts');
        expect(focused('/plugins/acme.notes/notes/today').selectedRailEntryId).toBe('sessions');
        expect(focused('/session/abc').selectedRailEntryId).toBeNull();
        // A folder's Work is marked on the folder's own row, as a Session is on its.
        expect(focused('/session-folder/abc')).toMatchObject({ selectedRailEntryId: null, railEntryId: 'sessions' });
        expect(focused('/runs').selectedRailEntryId).toBe('runs');
        expect(focused('/').selectedRailEntryId).toBe('sessions');
    });

    it('keeps a cold app-page route out of the Store and addressable while the plugin catalog is pending', () => {
        const pending = catalog([]);
        const declared = page('triage');
        const ready = catalog([declared]);
        const href = `${declared.routePath}/entries/example%3A1?view=mine`;
        const cold = resolveAppShellLocation(pending, href);
        expect(cold.column).toEqual({ kind: 'none' });
        expect(resolveAppShellLocation(ready, href).column).toBe(cold.column);
        expect(resolveAppShellLocation(pending, '/plugins/listing').column).toEqual({ kind: 'builtin', id: 'plugins' });

        const target = resolveDestinationRefFromHref(pending, href);
        expect(target).toEqual({
            kind: declared.id,
            params: { pluginId: declared.pluginId, localId: declared.localId, subPath: 'entries/example:1', view: 'mine' },
        });
        expect(target).toEqual(resolveDestinationRefFromHref(ready, href));
        expect(hrefForDestinationRef(pending, target!)).toBe(href);
    });

    it("stands a plugin page's own column beside it, and peeks it from its rail icon", () => {
        const withColumn = page('triage', undefined, undefined, { columnPlacement: {} as PluginPage['placement'] });
        const destinations = catalog([withColumn, page('notes')]);
        const location = resolveAppShellLocation(destinations, '/plugins/acme.triage/triage/views/mine');
        expect(location.railEntryId).toBe('plugin:acme.triage:triage');
        expect(location.column).toEqual({ kind: 'plugin', destinationId: 'plugin:acme.triage:triage' });
        // The model is referentially stable for the same destination.
        expect(resolveAppShellLocation(destinations, '/plugins/acme.triage/triage').column).toBe(location.column);
        const rail = buildAppRailEntries(destinations);
        expect(resolveAppRailEntryColumn(rail.plugins.find((entry) => entry.id === 'plugin:acme.triage:triage')!))
            .toBe(location.column);
        expect(resolveAppRailEntryColumn(rail.plugins.find((entry) => entry.id === 'plugin:acme.notes:notes')!)).toBeNull();
    });

    it('reserves and peeks no column for an unavailable plugin page, whose column renderer mounts nothing', () => {
        const disabled = { ...page('triage', undefined, undefined, { columnPlacement: {} as PluginPage['placement'] }), disabledReason: 'plugin_disabled' } as PluginPage;
        const destinations = catalog([disabled]);
        expect(resolveAppShellLocation(destinations, '/plugins/acme.triage/triage').column).toEqual({ kind: 'none' });
        const entry = buildAppRailEntries(destinations).plugins.find((candidate) => candidate.id === 'plugin:acme.triage:triage');
        expect(entry && resolveAppRailEntryColumn(entry)).toBeFalsy();
    });

    it('never places a plugin in the Settings column: settings contributions are settings pages', () => {
        const destinations = catalog([page('prefs', { kind: 'column', column: 'settings' })]);
        expect(destinations.find((destination) => destination.id === 'plugin:acme.prefs:prefs')?.placement)
            .toEqual({ kind: 'rail', region: 'plugins' });
    });

    it('peeks only the rail entries whose destination has a column', () => {
        const rail = buildAppRailEntries(catalog([page('notes')]));
        const columns = Object.fromEntries([...rail.app, ...rail.plugins, ...rail.account].map((entry) => {
            const column = resolveAppRailEntryColumn(entry);
            return [entry.id, column?.kind === 'builtin' ? column.id : column?.kind ?? null];
        }));
        expect(columns).toMatchObject({
            sessions: 'sessions', search: null, inbox: null, projects: 'projects', workflows: 'workflows',
            plugins: 'plugins', 'plugin:acme.notes:notes': null, settings: 'settings',
        });
    });
});


it('keys rail moves by the resulting shared pin position, including list-only pins', () => {
    const scope = { serverId: 'home', accountId: 'account' };
    const move = (target: string, instructionKind: 'reorder-before' | 'reorder-after'): SessionOrganizationMoveInput => ({
        scope, projection: 'rail', sourceKind: 'leaf', sourceRowId: treeRowId.session('home', 'moving'),
        targetRowId: treeRowId.session('home', target), instructionKind, containerId: 'pinned', parentRowId: null, depth: 0,
        edge: instructionKind === 'reorder-before' ? 'top' : 'bottom',
    });
    const pins = ['a', 'b', 'c', 'moving'];
    const gap = resolveAppRailBotDropDestinationKey?.(move('a', 'reorder-after'), pins);
    expect(gap).toEqual(expect.any(String));
    expect(resolveAppRailBotDropDestinationKey?.(move('b', 'reorder-before'), pins)).toBe(gap);
    expect(resolveAppRailBotDropDestinationKey?.(move('c', 'reorder-after'), pins)).not.toBe(gap);
    const sharedPins = ['a', 'list-only', 'b', 'moving'];
    expect(resolveAppRailBotDropDestinationKey?.(move('a', 'reorder-after'), sharedPins))
        .not.toBe(resolveAppRailBotDropDestinationKey?.(move('b', 'reorder-before'), sharedPins));
});


it('offers the existing deployments destination in overflow and preserves a deliberate pin', () => {
    const destinations = catalog([]);
    const entries = buildAppRailEntries(destinations);
    const item = buildAppRailPlacementItems(entries, false).find(item => item.id === 'deployments');
    expect(item).toMatchObject({ entry: { routePath: '/projects/deployments', signal: 'deploymentAttentionCount' } });
    expect(ids(resolveNavigationPlacements(buildAppRailPlacementItems(entries, false)).overflow)).toContain('deployments');
    const pinned = resolveNavigationPlacements(buildAppRailPlacementItems(entries, false),
        { orderedIds: [], placements: { deployments: 'pinned' } });
    expect(ids(pinned.pinned)).toContain('deployments');
    expect(destinations.find(destination => destination.id === 'projects')).toMatchObject({ signal: 'deploymentAttentionCount' });
});

it('offers Monitoring in the Library band right after Services, opening its own page', () => {
    const destinations = catalog([]);
    const rail = buildAppRailEntries(destinations);
    const order = ids(rail.app);
    expect(order.indexOf('monitoring')).toBe(order.indexOf('deployments') + 1);
    expect(rail.app.find(entry => entry.id === 'monitoring')).toMatchObject({ routePath: '/monitoring', activation: 'navigate' });
});

// Owner 11-28 (servers IA, rail C): a destination joins the rail the first time the person has something there.
it('lets Deployments, Monitoring and Machines join the rail once the person has something there; their own placement wins', () => {
    const entries = buildAppRailEntries(catalog([]));
    const fresh = resolveNavigationPlacements(buildAppRailPlacementItems(entries, false));
    expect(ids(fresh.overflow)).toEqual(expect.arrayContaining(['deployments', 'monitoring', 'app-rail-machines']));
    const arrived = buildAppRailPlacementItems(entries, false, new Set(['deployments', 'monitoring', 'app-rail-machines']));
    const joined = resolveNavigationPlacements(arrived);
    expect(ids(joined.pinned)).toEqual(expect.arrayContaining(['deployments', 'monitoring', 'app-rail-machines']));
    // Nothing else moves: Usage, Boards and the rest still wait in More.
    expect(ids(joined.overflow)).toEqual(expect.arrayContaining(['app-rail-usage', 'boards', 'artifacts']));
    const chosen = resolveNavigationPlacements(arrived, { orderedIds: [], placements: { deployments: 'overflow', monitoring: 'hidden' } });
    expect(ids(chosen.overflow)).toContain('deployments');
    expect(ids(chosen.hidden)).toContain('monitoring');
    expect(ids(chosen.pinned)).toContain('app-rail-machines');
});
