import { describe, expect, it } from 'vitest';
import { installPanelCommonModuleMocks } from '@/components/ui/panels/panelTestHelpers';
import { createRootStackRouteOptions, resolveRootStackRouteOptions } from './rootStackRouteOptions';
import { workspaceRouteFiles } from '@/components/appShell/workspace/workspaceRoutes';
import { LINK_QUESTION_ROUTE_NAMES } from '@/components/appShell/workspace/workspacePageOverlayRoutes';

installPanelCommonModuleMocks();

describe('root route identity ownership', () => {
    it('distinguishes a root leaf module from a nested navigator index at the same URL', () => {
        const options = createRootStackRouteOptions('auto');
        expect(resolveRootStackRouteOptions(options, workspaceRouteFiles.artifacts)).toMatchObject({ headerShown: false });
        expect(resolveRootStackRouteOptions(options, workspaceRouteFiles.settings)).toBeUndefined();
    });
    it('leaves the dev navigator to own its child chrome, without another outer bar', () => {
        expect(createRootStackRouteOptions('auto')['dev']).toMatchObject({ headerShown: false });
    });
    it.each(['share/[token]', 'mtls'] as const)('draws no outer bar over the connect family frame of %s', (name) => {
        expect(createRootStackRouteOptions('auto')[name]).toMatchObject({ headerShown: false });
    });
    it('asks every link question over Home on the web', () => {
        const options = createRootStackRouteOptions('auto');
        for (const name of LINK_QUESTION_ROUTE_NAMES) {
            expect(options[name], name).toMatchObject({ headerShown: false, presentation: 'transparentModal' });
        }
    });
    // The root stack applies a route's options only to a screen it registers; an unregistered route
    // takes the stack's default bar, which then sits over a page that heads itself.
    it('registers every root route whose bar it hides on the root stack', async () => {
        const [{ readFileSync }, { resolve }, { PROJECT_PAGE_ROUTE_NAMES }] = await Promise.all([
            import('node:fs'),
            import('node:path'),
            import('@/components/workspaceCockpit/project/projectPages'),
        ]);
        const layout = readFileSync(resolve(__dirname, '../../../app/(app)/_layout.tsx'), 'utf8');
        const registered = new Set<string>([
            ...[...layout.matchAll(/name="([^"]+)"/g)].map((match) => match[1]!),
            ...PROJECT_PAGE_ROUTE_NAMES,
        ]);
        const hidden = Object.entries(createRootStackRouteOptions('auto'))
            .filter(([, options]) => options.headerShown === false)
            .map(([name]) => name);
        // The root stack registers one screen for every Session route: its layout is a Slot, and that
        // screen's own options resolve the nested page (`buildSessionRouteScreenOptions`).
        expect(registered.has('session/[id]')).toBe(true);
        const nested = (name: string) => name.startsWith('session/[id]/');
        expect(hidden.filter((name) => !registered.has(name) && !nested(name))).toEqual([]);
    });
    it.each([
        ['session/[id]/info', 'sessionInfo.title'],
        ['session/[id]/log', 'sessionLog.title'],
        ['session/[id]/usage', 'usage.sessionUsage'],
        ['session/[id]/template', 'botTemplates.title'],
        ['session/[id]/file', 'common.fileViewer'],
        ['session/[id]/commit', 'common.commit'],
        ['session/[id]/message/[messageId]', 'common.message'],
    ] as const)('gives direct and retained %s routes the same named header as the Session stack', (name, headerTitle) => {
        const options = createRootStackRouteOptions('auto');
        expect(resolveRootStackRouteOptions(options, workspaceRouteFiles[name])).toMatchObject({
            headerShown: true, headerTitle,
        });
    });
    it('inherits Friends management identity while Add friend stays in its page header', () => {
        const options = createRootStackRouteOptions('auto');
        expect(resolveRootStackRouteOptions(options, workspaceRouteFiles['friends/manage'])).toMatchObject({
            headerShown: true, headerTitle: 'navigation.friends', headerBackTitle: 'common.back',
        });
        expect(options['friends/manage'].headerRight).toBeUndefined();
    });
    it.each(['artifacts/index', 'boards/index'] as const)(
        'leaves %s identity with its always-visible PageHeader', name => {
            expect(createRootStackRouteOptions('auto')[name].headerShown).toBe(false);
        },
    );
    it('retains kind chrome for entity identities and stack identity for pages without their own title', () => {
        const options = createRootStackRouteOptions('auto');
        expect(options['artifacts/new']).toMatchObject({ headerShown: true, headerTitle: 'artifacts.browser.newDocument' });
        expect(options['artifacts/edit/[id]']).toMatchObject({ headerShown: true, headerTitle: 'artifacts.browser.editDocument' });
        expect(options['workflows/[id]/index']).toMatchObject({ headerShown: true, headerTitle: 'workflows.page.chromeTitle' });
        expect(options['boards/[boardId]']).toMatchObject({ headerShown: true, headerTitle: 'boards.title' });
        expect(options['session/recent']).toMatchObject({ headerShown: true, headerTitle: 'sessionHistory.title' });
        expect(options['workflows/index'].headerShown).toBe(false);
    });
    // COMPETITOR-1118 H11: the phone Runs deep link drew a native "Runs" bar over the destination page's own head.
    it.each(['workflows/runs/index', 'workflows/events/index'] as const)(
        'opens %s in the Workflows destination chrome, whose page draws its one header', name => {
            const options = createRootStackRouteOptions('auto');
            expect(options['workflows/index'].headerShown).toBe(false);
            expect(options[name].headerShown).toBe(false);
        },
    );
    // COMPETITOR-1118 H11: the phone plugin listing named itself in the bar, its crumb and its header.
    it.each(['plugins/listing', 'plugins/[pluginId]'] as const)('leaves the %s bar to Back; its header names the plugin', name => {
        expect(createRootStackRouteOptions('auto')[name]).toMatchObject({ headerShown: true, headerTitle: '', headerBackTitle: 'common.back' });
    });
    it('keeps Back available while a cold Artifact has no title to publish', () => {
        const options = createRootStackRouteOptions('auto');
        expect(resolveRootStackRouteOptions(options, workspaceRouteFiles['artifacts/[id]'])).toMatchObject({
            headerShown: true, headerTitle: '', headerBackTitle: 'common.back',
        });
    });
    it('lets the phone Home route show the Atmosphere wallpaper, with no fixed header Back over its cards', () => {
        // Home's Back is on its own head line (HomeHub), so it scrolls away with the head instead of floating over
        // the cards; the route paints no opaque sheet over the picture (owner 1111).
        expect(createRootStackRouteOptions('auto')['home']).toMatchObject({
            headerShown: false, contentStyle: { backgroundColor: 'transparent' },
        });
    });
    it.each([
        ['automations/index', 'navigation.automations'],
        ['automations/[id]', 'navigation.automation'],
        ['automations/new', 'navigation.newAutomation'],
        ['automations/edit', 'automations.edit.title'],
        ['automations/settings', 'automations.settings.title'],
    ] as const)('declares the central header title for %s', (name, title) => {
        expect(createRootStackRouteOptions('auto')[name]).toMatchObject({ headerShown: true, headerTitle: title });
    });
    it('gives the Store Bots page the Store chrome with its way back on a phone', () => {
        const options = createRootStackRouteOptions('auto');
        const bots = resolveRootStackRouteOptions(options, workspaceRouteFiles['plugins/bots']);
        // The Store root is also a bar destination, which alone adds the tab rule's `animation: 'none'`.
        const { animation: _tabAnimation, ...storeChrome } = options['plugins/index'];
        // Opened by its link it also leads to the Store; the Store itself has the tab bar.
        expect({ ...bots, headerFallbackLeft: undefined }).toEqual(storeChrome);
        expect(bots).toHaveProperty('headerFallbackLeft', expect.any(Function));
        expect(bots).toMatchObject({ headerShown: true, headerBackTitle: 'common.back' });
    });
    it('gives the secret requirement picker the same way back as the other New pickers', () => {
        // Its page header titles it; the stack bar carries Back (which cancels through the route), as on the profile picker.
        const options = createRootStackRouteOptions('auto');
        expect(options['new/pick/secret-requirement'].headerShown).not.toBe(false);
        expect(options['new/pick/secret-requirement']).toMatchObject({ headerTitle: '', headerBackTitle: 'common.back' });
    });
    it('gives a standalone Environment page its way back without the route pattern as its title', () => {
        // Its Project header names the page; the native bar only carries Back (it showed "deployments/[projectSourceId]").
        expect(resolveRootStackRouteOptions(createRootStackRouteOptions('auto'), workspaceRouteFiles['deployments/[projectSourceId]']))
            .toMatchObject({ headerShown: true, headerTitle: '', headerBackTitle: 'common.back' });
    });
    it('hides the shell header on terminal connect', () => {
        expect(createRootStackRouteOptions('auto')['terminal/connect']).toMatchObject({ headerShown: false });
        // A `happier://terminal` link lands on the index route; its surface titles itself (the welcome
        // pane signed out, the approval card signed in), so a shell bar would be a second title.
        expect(createRootStackRouteOptions('auto')['terminal/index']).toMatchObject({ headerShown: false });
    });
    // Owner 2026-11-17: a tab shows its screen directly. Every destination the phone bar can hold (the catalog's
    // rail destinations, pinned from More) and every Project page tab switches with no stack slide.
    it('switches every tab-bar destination and Project page tab in place, with no push slide', async () => {
        const { isCompactAppDestinationVisible, isPushedPhoneDestination, resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
        const { matchWorkspaceDestinationRoute } = await import('@/components/appShell/workspace/workspaceRoutes');
        const { PROJECT_PAGES } = await import('@/components/workspaceCockpit/project/projectCockpitState');
        const options = createRootStackRouteOptions('auto');
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: true, inbox: true, discussions: true, search: true, workflows: true, friends: true, bots: true, botsRoster: true,
        } });
        const tabRoutes = [
            ...catalog.filter(destination => destination.placement.kind === 'rail' && destination.activation === 'navigate'
                && !isPushedPhoneDestination(destination) && isCompactAppDestinationVisible(destination)).map(destination => destination.routePath),
            ...PROJECT_PAGES.map(page => `/projects/p1/${page}`),
        ];
        const animations = Object.fromEntries(tabRoutes.map((path) => {
            const routeKey = matchWorkspaceDestinationRoute(path)?.routeKey;
            const routeOptions = routeKey === undefined ? undefined
                : resolveRootStackRouteOptions(options, workspaceRouteFiles[routeKey as keyof typeof workspaceRouteFiles]) ?? options[routeKey];
            return [path, routeOptions?.animation];
        }));
        expect(Object.entries(animations).filter(([, animation]) => animation !== 'none')).toEqual([]);
        // More's Home row (not a catalog destination) opens Home the same way.
        expect(options['home'].animation).toBe('none');
    });
    it('opens settings as a non-animated app-shell destination, never as a modal', () => {
        const settings = createRootStackRouteOptions('auto')['settings'];
        expect(settings).toMatchObject({ headerShown: false, animation: 'none' });
        expect(settings.presentation).toBeUndefined();
        expect(settings.webModalStyle).toBeUndefined();
    });
});
