import { Platform } from 'react-native';
import type { Stack } from 'expo-router';
import { createElement, type ComponentProps } from 'react';
import type { WebRouteModalOptions } from './routeModal/WebRouteModalPresenter';
import { t } from '@/text';
import type { NewSessionPresentationModeV1 } from '@/sync/domains/settings/registry/account/accountSessionCreationSettingDefinitions';
import { createFriendsStackScreenOptions, createInboxStackScreenOptions } from '@/utils/navigation/createSocialStackScreenOptions';
import { resolveNewSessionRoutePresentation, resolveNewSessionWebModalStyle, type NewSessionScreenVariant, resolveNewSessionPickerRoutePresentation, resolveNewSessionPickerWebModalStyle, resolveNewSessionSecretRequirementRoutePresentation } from '@/components/sessions/new/navigation/newSessionPresentation';
import { createSessionPageScreenOptions } from '@/components/navigation/sessionRouteScreenOptions';
import type { Href } from '@/components/appShell/workspace/destinationRoute';
import type { DestinationScreenOptions } from '@/components/appShell/workspace/DestinationInstanceHost';
import { RouteFallbackBackButton } from './sessionsFallbackBack';
import { PROJECT_PAGE_ROUTE_NAMES } from '@/components/workspaceCockpit/project/projectPages';
import { LINK_QUESTION_ROUTE_NAMES } from '@/components/appShell/workspace/workspacePageOverlayRoutes';

export type StackScreenOptions = Exclude<NonNullable<ComponentProps<typeof Stack.Screen>['options']>, (...args: never[]) => unknown>
    & Pick<WebRouteModalOptions, 'webModalStyle'> & Pick<DestinationScreenOptions, 'headerFallbackLeft'>;
const MAIN_TAB_STACK_SCREEN_OPTIONS = { animation: 'none' } as const;

/**
 * The root routes a tab bar switches between: the phone bar's destinations (the Sessions root, Inbox, Friends,
 * Settings and everything More can pin), Home, and the Project page tabs. A tab is a peer view, so it shows its
 * screen directly, with no push or pop slide (owner 2026-11-17). Pages pushed from a destination keep the stack's
 * motion. `rootStackRouteOptions.test.ts` derives the bar's routes from the destination catalog, so a new destination
 * without an entry here fails there.
 */
const TAB_DESTINATION_ROUTES: ReadonlySet<string> = new Set([
    'index', 'inbox/index', 'friends/index', 'settings', 'home',
    'workflows/index', 'projects/index', 'projects/deployments', 'discussions/index', 'boards/index', 'artifacts/index',
    'reviews/index', 'plugins/index', 'machines/index', 'monitoring/index',
    ...PROJECT_PAGE_ROUTE_NAMES,
]);

export function createNewSessionStackScreenOptions({ mode, variant, platformOs, floating }: Readonly<{
    mode: NewSessionPresentationModeV1;
    variant: NewSessionScreenVariant;
    platformOs: string;
    floating: boolean;
}>): StackScreenOptions {
    const presentation = resolveNewSessionRoutePresentation({
        mode: mode,
        variant: variant,
        platformOs: platformOs,
    });
    if (floating) {
        return {
            // The composer paints its own backdrop and owns its own close control, so the
            // navigator contributes no chrome at all.
            headerShown: false,
            title: t('newSession.title'),
            presentation,
            // Required on BOTH platforms. The entrance is owned in Reanimated inside the
            // screen because a native-stack transition moves the WHOLE view — the backdrop
            // would slide up with the card instead of fading in place. On iOS every value
            // except `fade`/`flip` leaves UIKit's CoverVertical anyway, and on Android the
            // default would otherwise animate the screen BELOW, which is visible through a
            // transparent presentation.
            animation: 'none',
            // native-stack already omits its own opaque background for the transparent
            // presentations, but `createAppStackScreenOptions` supplies `surface.base` for
            // every screen and is applied after it.
            contentStyle: { backgroundColor: 'transparent' },
            // `UIModalPresentationOverFullScreen` has no sheet presentation controller, so
            // there is no interactive pull-to-dismiss to enable.
            gestureEnabled: false,
            fullScreenGestureEnabled: false,
        };
    }
    return {
        headerTitle: t('newSession.title'),
        headerShown: true,
        headerBackTitle: t('common.cancel'),
        presentation,
        // Swipe-to-dismiss is not consistently available across platforms; always provide a close button.
        headerBackVisible: false,
        headerLeft: () => null,
        webModalStyle: resolveNewSessionWebModalStyle({
            mode: mode,
            variant: variant,
            platformOs: platformOs,
        }),
    };
}

/** Canonical root declarations, consumed by Expo and retained workspace destinations. */
export function createRootStackRouteOptions(newSessionPresentationMode: NewSessionPresentationModeV1): Readonly<Record<string, StackScreenOptions>> {
    const options = (() => {
        const back = t('common.back');
        const cancel = t('common.cancel');
        const hiddenHeader: StackScreenOptions = { headerShown: false };
        const blankBack: StackScreenOptions = {
            headerTitle: '',
            headerBackTitle: back,
        };
        const visibleBlankBack: StackScreenOptions = {
            headerShown: true,
            headerTitle: '',
            headerBackTitle: back,
        };
        const pageWithBack = (testID: string, fallbackHref: Href): StackScreenOptions => ({
            ...visibleBlankBack,
            headerLeft: ({ tintColor }) => createElement(RouteFallbackBackButton, { testID, fallbackHref, tintColor }),
        });
        /** The way back while the page publishes none of its own (still loading, or its item is gone). */
        const fallbackBack = (testID: string, fallbackHref: Href): StackScreenOptions => ({
            headerFallbackLeft: ({ tintColor }) => createElement(RouteFallbackBackButton, { testID, fallbackHref, tintColor }),
        });
        const visibleSessionHistory: StackScreenOptions = {
            headerShown: true,
            headerTitle: t('sessionHistory.title'),
            headerBackTitle: back,
        };

        return {
            index: {
                headerShown: false,
                headerTitle: '',
            },
            inboxIndex: {
                ...createInboxStackScreenOptions(t),
            },
            friendsIndex: {
                ...createFriendsStackScreenOptions(t),
            },
            hiddenHeader,
            // Over Home on the web, as the floating composer is; its sheet paints its own ground there. A native device asks on a page.
            linkQuestion: Platform.OS === 'web' ? {
                ...hiddenHeader, presentation: 'transparentModal', animation: 'none',
                contentStyle: { backgroundColor: 'transparent' }, gestureEnabled: false,
            } : hiddenHeader,
            'all-tabs': {
                headerShown: false,
                title: t('phoneNav.allTabs.title'),
                presentation: 'fullScreenModal',
                animation: 'fade',
            },
            // Presentation belongs to the declaration: clearing a mounted
            // screen's options must not move it between Expo's card/modal trees.
            newPicker: {
                ...blankBack,
                presentation: resolveNewSessionPickerRoutePresentation({ mode: newSessionPresentationMode, platformOs: Platform.OS }),
                webModalStyle: resolveNewSessionPickerWebModalStyle({ mode: newSessionPresentationMode, platformOs: Platform.OS, sizing: 'fill' }),
            },
            // A picker whose rows are all known at first paint fits them instead of filling the card.
            newPickerContentSized: {
                ...blankBack,
                presentation: resolveNewSessionPickerRoutePresentation({ mode: newSessionPresentationMode, platformOs: Platform.OS }),
                webModalStyle: resolveNewSessionPickerWebModalStyle({ mode: newSessionPresentationMode, platformOs: Platform.OS, sizing: 'content' }),
            },
            settings: {
                // Nested navigator; per-settings-screen headers are configured in `settings/_layout.tsx`.
                // Settings is a destination on every form factor: the phone's tab, and the app rail's
                // Settings on tablets and desktops, whose column holds its navigation (`AppShellColumn`).
                headerShown: false,
            },
            desktopActivityOverlay: {
                headerShown: false,
                contentStyle: {
                    backgroundColor: 'transparent',
                },
            },
            automationsIndex: {
                headerShown: true,
                headerTitle: t('navigation.automations'),
                headerBackTitle: back,
            },
            automationsId: {
                headerShown: true,
                headerTitle: t('navigation.automation'),
                headerBackTitle: back,
            },
            automationsNew: {
                headerShown: true,
                headerTitle: t('navigation.newAutomation'),
                headerBackTitle: back,
            },
            automationsEdit: {
                headerShown: true,
                headerTitle: t('automations.edit.title'),
                headerBackTitle: back,
            },
            workflowsIndex: {
                // The library's PageHeader owns its identity and creation actions.
                headerShown: false,
                headerTitle: t('workflows.title'),
                headerBackTitle: back,
            },
            boards: {
                // Entity names live in the canvas; its kind/back chrome stays distinct.
                headerShown: true,
                headerTitle: t('boards.title'),
                headerBackTitle: back,
            },
            workflowsDetail: {
                headerShown: true,
                // The editable name lives in the page; the chrome names the kind only.
                headerTitle: t('workflows.page.chromeTitle'),
                headerBackTitle: back,
            },
            workflowsRunDetail: {
                headerShown: true,
                headerTitle: t('workflows.run.title'),
                headerBackTitle: back,
            },
            workflowsEvent: {
                headerShown: true,
                headerTitle: t('workflows.tabs.events'),
                headerBackTitle: back,
            },
            automationsSettings: {
                headerShown: true,
                headerTitle: t('automations.settings.title'),
                headerBackTitle: back,
            },
            workflowsRunSettings: {
                headerShown: true,
                headerTitle: t('workflows.destination.runSettingsPage.title'),
                headerBackTitle: back,
            },
            visibleBlankBack,
            sessionsLibrary: pageWithBack('sessions-library-back', '/'),
            sessionRecent: visibleSessionHistory,
            sessionArchived: visibleSessionHistory,
            teamSessions: {
                headerShown: true,
                headerTitle: t('settings.sessions'),
                headerBackTitle: back,
            },
            // The main sidebar's Store destination (Discover, kinds, Installed); Settings keeps "Plugins".
            pluginsIndex: {
                headerShown: true,
                headerTitle: t('settingsPlugins.surfaces.storeTitle'),
                headerBackTitle: back,
            },
            // Entity pages (a listing and an installed plugin): their own header names the plugin, so the native title stays empty.
            pluginsDetail: pageWithBack('plugin-detail-back', '/plugins'),
            changelog: {
                headerShown: true,
                headerTitle: t('navigation.whatsNew'),
                headerBackTitle: back,
            },
            // Titled like its Settings route and catalog entry: one title for the Homes page.
            // `/server` either forwards a legacy link at once or is Home recovery, a step that heads itself.
            server: hiddenHeader,
            // The phone's Account & Homes page: the desktop account/Home popover's content.
            accountHomes: {
                headerShown: true,
                headerTitle: t('accountPopover.pageTitle'),
                headerBackTitle: back,
            },
            artifactsIndex: {
                // The browser's PageHeader owns its identity and creation actions.
                headerShown: false,
                headerTitle: t('artifacts.title'),
                headerBackTitle: back,
            },
            // The Artifact publishes its own title once known. The route only provides the way back.
            artifactsId: pageWithBack('artifact-detail-back', '/artifacts'),
            reviewsId: pageWithBack('review-detail-back', '/reviews'),
            projectAppMap: pageWithBack('app-map-back', '/projects'),
            // A Review's file on its captured changes: the file heads itself, the bar carries Back.
            capturedFile: pageWithBack('captured-file-back', '/reviews'),
            artifactsNew: {
                // The action/kind chrome is distinct from the editable entity name; the route writes a Doc,
                // so it reads as the Docs browser's own create action does.
                headerShown: true,
                headerTitle: t('artifacts.browser.newDocument'),
                headerBackTitle: cancel,
            },
            artifactsEdit: {
                // Loading/refusal states have no editor PageHeader yet; keep Back reachable. The route edits a Doc,
                // so it is named as "New document" is.
                headerShown: true,
                headerTitle: t('artifacts.browser.editDocument'),
                headerBackTitle: cancel,
            },
            // Add friend is the page's own PageHeader action, so every host shows it from one place.
            friendsManage: {
                headerShown: true,
                headerTitle: t('navigation.friends'),
                headerBackTitle: back,
            },
            friendsSearch: {
                headerShown: true,
                headerTitle: t('friends.addFriend'),
                headerBackTitle: back,
            },
            userId: visibleBlankBack,
            // An open Environment publishes its own Back, to the Environment list.
            deployment: { ...visibleBlankBack, ...fallbackBack('deployment-back', '/projects/deployments') },
            teamSetup: pageWithBack('team-setup-back', '/settings/teams'),
            botTemplate: pageWithBack('bot-template-back', '/'),
            blankBack,
            // Its page header titles it; the stack bar carries Back, like the other New pickers.
            newPickSecretRequirement: {
                ...blankBack,
                presentation: resolveNewSessionSecretRequirementRoutePresentation({
                    mode: newSessionPresentationMode,
                    platformOs: Platform.OS,
                }),
            },
            zenIndex: hiddenHeader,
            zenNew: {
                presentation: 'modal',
                headerTitle: t('navigation.zenNewTask'),
                headerBackTitle: cancel,
            },
            zenView: {
                presentation: 'modal',
                headerTitle: t('navigation.zenTaskDetails'),
                headerBackTitle: back,
            },
        } satisfies Record<string, StackScreenOptions>;
    })();
    const routes: Record<string, StackScreenOptions> = {
        'index': options.index,
        'sessions': options.sessionsLibrary,
        'inbox/index': options.inboxIndex,
        'friends/index': options.friendsIndex,
        'discussions/index': options.hiddenHeader,
        'discussions/new': options.visibleBlankBack,
        'discussions/storage': options.visibleBlankBack,
        'discussions/[discussionId]': options.visibleBlankBack,
        'oauth/[provider]': options.hiddenHeader,
        'oauth/mcp/callback': options.hiddenHeader,
        'oauth/connected-account/callback': options.hiddenHeader,
        'all-tabs': options['all-tabs'],
        'settings': options.settings,
        'dev': options.hiddenHeader,
        'plugins/index': options.pluginsIndex,
        'plugins/listing': options.pluginsDetail,
        // A Store kind page reached from the Bots popover: the Store's bar and its way back, like the Store's other kinds.
        'plugins/bots': options.pluginsIndex,
        // A saved browser profile's Extensions, pushed from a Store Installed extension row: the Store's bar and its way back.
        'plugins/browser-profile': options.pluginsIndex,
        'plugins/[pluginId]': options.pluginsDetail,
        'desktop/activity-overlay': options.desktopActivityOverlay,
        'automations/index': options.automationsIndex,
        'automations/[id]': options.automationsId,
        'automations/[id]/runs/[runId]': options.visibleBlankBack,
        'automations/new': options.automationsNew,
        'automations/edit': options.automationsEdit,
        'automations/settings': options.automationsSettings,
        'workflows/index': options.workflowsIndex,
        // The phone collection owns its title; entity pages still need their way back.
        'boards/index': { ...options.boards, headerShown: false },
        'boards/[boardId]': options.boards,
        'workflows/runs/[runId]': options.workflowsRunDetail,
        // The Runs and Events deep links are the destination with its switch moved: the page draws the one head.
        'workflows/runs/index': options.workflowsIndex,
        'workflows/events/index': options.workflowsIndex,
        'workflows/events/[eventKey]': options.workflowsEvent,
        'workflows/settings': options.workflowsRunSettings,
        'projects/[workspaceRefId]/terminal': options.hiddenHeader,
        // The page publishes its own title; a cold link still has a way back.
        'projects/app-map': options.projectAppMap,
        'projects/index': options.hiddenHeader,
        'projects/[workspaceRefId]/index': options.hiddenHeader,
        ...Object.fromEntries(PROJECT_PAGE_ROUTE_NAMES.map(name => [name, options.hiddenHeader])),
        // A standalone Environment page: its Project header names it, so the native bar carries only Back.
        'deployments/[projectSourceId]': options.deployment,
        'session/recent': options.sessionRecent,
        'session/archived': options.sessionArchived,
        ...Object.fromEntries(Object.entries(createSessionPageScreenOptions()).map(([name, options]) => [`session/[id]/${name}`, options])),
        'teams/[teamId]/sessions': options.teamSessions,
        'teams/[teamId]/sign-in': options.hiddenHeader,
        // The page heads itself with the Team's lockup; the header only carries Back.
        'teams/[teamId]/setup': options.teamSetup,
        // An older account QR's answer is a signed-out step; it heads itself.
        account: options.hiddenHeader,
        // A Source setup link heads itself: a signed-out step, or the Sources page with its own Back.
        'projects/setup': options.hiddenHeader,
        'terminal/index': options.hiddenHeader,
        'scan/terminal': options.hiddenHeader,
        // A link asks on the connect family's frame, over Home on the web; what follows its answer heads itself.
        ...Object.fromEntries(LINK_QUESTION_ROUTE_NAMES.map(name => [name, options.linkQuestion])),
        // So does a certificate's return, on its own page.
        mtls: options.hiddenHeader,
        'scan/account': options.hiddenHeader,
        'homes/sign-in': options.hiddenHeader,
        'restore/index': options.hiddenHeader,
        'restore/show-qr': options.hiddenHeader,
        'restore/manual': options.hiddenHeader,
        'restore/lost-access': options.hiddenHeader,
        'auth/password/recover': options.hiddenHeader,
        'auth/email/verify/[token]': options.hiddenHeader,
        'auth/password/reset/[token]': options.hiddenHeader,
        'changelog': options.changelog,
        'server': options.server,
        // Home paints its own Atmosphere picture, so no opaque screen background covers it. It has no native header: its
        // Back is on its own head line (HomeHub), so the cards never scroll under a fixed Back (owner 1111).
        'home': { ...options.hiddenHeader, contentStyle: { backgroundColor: 'transparent' } },
        'homes/index': options.accountHomes,
        'artifacts/index': options.artifactsIndex,
        'artifacts/[id]': options.artifactsId,
        // A Review's page is the same reader under Reviews.
        'reviews/[id]': options.reviewsId,
        'files/captured': options.capturedFile,
        'artifacts/new': options.artifactsNew,
        'bot-template': options.botTemplate,
        'artifacts/edit/[id]': options.artifactsEdit,
        'friends/manage': options.friendsManage,
        'friends/search': options.friendsSearch,
        'user/[id]': options.userId,
        'new/pick/machine': options.newPicker,
        'new/pick/path': options.newPicker,
        'new/pick/profile': options.newPicker,
        'new/pick/server': options.newPickerContentSized,
        'new/pick/profile-edit': options.newPicker,
        'new/pick/preview-machine': options.newPicker,
        'new/pick/secret-requirement': options.newPickSecretRequirement,
        'zen/index': options.zenIndex,
        'zen/new': options.zenNew,
        'zen/view': options.zenView,
        'workflows/[id]/index': options.workflowsDetail,
        'workflows/edit': options.workflowsDetail,
        'workflows/new': options.workflowsDetail,
        // Bar destinations with no options of their own: the stack defaults, plus the tab rule below.
        'machines/index': {},
        'monitoring/index': {},
        'projects/deployments': {},
    };
    // A titled page opened by its link has nothing behind it, so its bar leads to the page's section (Home without one).
    // A page's own Back, and the ordinary one once there is history, come first.
    for (const [name, route] of Object.entries(routes)) {
        if (TAB_DESTINATION_ROUTES.has(name) || route.headerShown === false || !route.headerTitle
            || route.headerLeft || route.headerFallbackLeft) continue;
        const section = name.split('/', 1)[0];
        const fallbackHref = (TAB_DESTINATION_ROUTES.has(`${section}/index`) ? `/${section}` : '/') as Href;
        routes[name] = { ...route, headerFallbackLeft: ({ tintColor, canGoBack }) => canGoBack ? null
            : createElement(RouteFallbackBackButton, { testID: 'route-fallback-back', fallbackHref, tintColor }) };
    }
    for (const name of TAB_DESTINATION_ROUTES) routes[name] = { ...routes[name], ...MAIN_TAB_STACK_SCREEN_OPTIONS };
    return routes;
}

/** Resolve an exact leaf module, without lending a nested navigator's options to its index. */
export function resolveRootStackRouteOptions(
    options: Readonly<Record<string, StackScreenOptions>>,
    moduleKey: string | undefined,
): StackScreenOptions | undefined {
    const name = moduleKey?.replace('./(app)/', '').replace(/\.tsx$/, '');
    return name ? options[name] : undefined;
}

