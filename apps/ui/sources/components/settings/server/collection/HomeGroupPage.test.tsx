import * as React from 'react';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { getRoutes } from 'expo-router/build/getRoutes';
import { getNavigationConfig } from 'expo-router/build/getLinkingConfig';
import { getStateFromPath } from 'expo-router/build/react-navigation/core/index';
import type { RequireContext } from 'expo-router/build/types';
import { act } from 'react-test-renderer';
import { MMKV } from 'react-native-mmkv';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import { scopedStorageId } from '@/utils/system/storageScope';

const routes = createExpoRouterMock();
vi.mock('expo-router', () => routes.module);
// Authentication, native UI and locale are environment boundaries. Collection,
// controller, profile persistence, group actions and membership controls stay real.
vi.mock('@/auth/context/AuthContext', () => ({
    useAuth: () => ({ isAuthenticated: false, refreshFromActiveServer: async () => {} }),
}));
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

vi.mock('@/components/ui/popover/Popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

// Collect the real UI graph before the behavior deadline; reset only its canonical
// profile caches so each seeded storage scope remains isolated without reloading it.
await import('./HomeGroupPage');
await import('./HomesCollection');
const { HomesSettingsIndex } = await import('./HomesSettingsIndex');
const { resetServerProfilesRuntimeForTests } = await import('@/sync/domains/server/serverProfiles');

beforeEach(() => {
    routes.resetParams();
    const scope = `home-group-draft-${crypto.randomUUID()}`;
    vi.stubEnv('EXPO_PUBLIC_HAPPY_STORAGE_SCOPE', scope);
    vi.stubEnv('EXPO_PUBLIC_HAPPY_SERVER_CONTEXT', '');
    const profiles = new MMKV({ id: scopedStorageId('server-profiles', scope) });
    profiles.set('server-state-v1', JSON.stringify({
        activeServerId: 'home-a',
        activeServerIdIsExplicit: true,
        servers: Object.fromEntries(['home-a', 'home-b', 'home-c'].map((id) => [id, {
            id, name: id, serverUrl: `https://${id}.example.test`,
            createdAt: 1, updatedAt: 1, lastUsedAt: 1, source: 'manual',
        }])),
        homeViewStateInitialized: true,
        homeViewState: { version: 1, groups: [], activeTargetKind: 'server', activeTargetId: 'home-a' },
    }));
    resetServerProfilesRuntimeForTests();
});

afterEach(() => {
    standardCleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

async function renderDraft(chromeShowsTitle = false) {
    const { HomeGroupPage } = await import('./HomeGroupPage');
    const { HomesCollectionProvider } = await import('./HomesCollection');
    const { NavigationTitleChromeProvider } = await import('@/components/ui/layout/PageHeader');
    const draft = <HomesCollectionProvider><HomeGroupPage groupId={null} /></HomesCollectionProvider>;
    return renderScreen(chromeShowsTitle
        ? <NavigationTitleChromeProvider showsTitle>{draft}</NavigationTitleChromeProvider>
        : draft);
}

describe('Home group draft', () => {
    it('can start a new group from the narrow Homes page with no groups yet', async () => {
        const { HomeGroupPage } = await import('./HomeGroupPage');
        const { HomesCollectionProvider } = await import('./HomesCollection');
        const homes = <HomesCollectionProvider><HomesSettingsIndex /></HomesCollectionProvider>;
        const screen = await renderScreen(homes);
        await screen.pressByTestIdAsync('settings.homes.addMenu.trigger');
        await vi.waitFor(() => expect(screen.findByTestId('dropdown-option-group')).not.toBeNull());
        await screen.pressByTestIdAsync('dropdown-option-group');
        await vi.waitFor(() => expect(routes.spies.push).toHaveBeenLastCalledWith('/settings/server/groups/draft/new'));

        await screen.update(<HomesCollectionProvider><HomeGroupPage groupId={null} /></HomesCollectionProvider>);
        await act(async () => screen.changeTextByTestId('settings.homes.groupDraft.name', 'Workshop Homes'));
        await screen.pressByTestIdAsync('settings.homes.groupDraft.save');
        expect(routes.spies.replace).toHaveBeenLastCalledWith('/settings/server');

        await screen.update(homes);
        expect(screen.findAllByProps({ title: 'Workshop Homes' }).length).toBeGreaterThan(0);
    });

    it.each([false, true])('shows the creation menu only where allowed as the Homes layout splits (locked: %s)', async (locked) => {
        if (locked) {
            vi.stubGlobal('isTauri', true);
            vi.stubGlobal('document', {});
            vi.stubGlobal('window', {
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
                __HAPPIER_WEB_RUNTIME_CONFIG__: {
                    organizationPolicyJson: JSON.stringify({
                        schemaVersion: 1,
                        organization: 'Example Co',
                        home: { url: 'https://home-a.example.test', locked: true },
                    }),
                },
            });
        }
        const { HappierListDetailLayout } = await import('@happier-dev/plugin-ui/presentation');
        const { HomesCollectionProvider, HomesCollectionRail } = await import('./HomesCollection');
        const screen = await renderScreen(<HomesCollectionProvider>
            <HappierListDetailLayout testID="homes-layout" minListWidth={260} minDetailWidth={480} preferredListRatio={0.5}
                list={layout => layout?.mode === 'split' ? <HomesCollectionRail /> : null}
                detail={<HomesSettingsIndex />} detailActive stackedPane="detail" />
        </HomesCollectionProvider>);
        for (const width of [390, 1200]) {
            await act(async () => screen.findHostByTestId('homes-layout')!.props.onLayout({
                nativeEvent: { layout: { x: 0, y: 0, width, height: 800 } },
            }));
            expect(screen.findAllByProps({ testID: 'settings.homes.addMenu.trigger' })
                .filter(node => typeof node.type === 'string')).toHaveLength(locked ? 0 : 1);
            if (locked) expect(screen.findByTestId('organization-policy-home')).not.toBeNull();
        }
    });

    it.each(['rail', 'page'] as const)('includes a Home address and sign-in state in its %s collection row accessible name', async (variant) => {
        const { HomesCollectionList, HomesCollectionProvider } = await import('./HomesCollection');
        const screen = await renderScreen(<HomesCollectionProvider><HomesCollectionList variant={variant} /></HomesCollectionProvider>);
        await vi.waitFor(() => {
            const row = screen.findHostByTestId('settings.homes.row.home-b');
            expect(row?.props.accessibilityLabel ?? row?.props['aria-label']).toContain('connectionStatus.summary.signInAgain');
        });
        const row = screen.findHostByTestId('settings.homes.row.home-b')!;
        const label = row.props.accessibilityLabel ?? row.props['aria-label'];
        expect(label).toContain('home-b');
        expect(label).toContain('home-b.example.test');
    });

    it('lists a member Home at the address the person kept, not the advertised one', async () => {
        const profiles = new MMKV({ id: scopedStorageId('server-profiles', process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE!) });
        const state = JSON.parse(profiles.getString('server-state-v1')!);
        state.servers['home-b'] = {
            ...state.servers['home-b'],
            serverUrl: 'https://advertised.example.test:53443',
            canonicalServerUrl: 'https://advertised.example.test:53443',
            serverIdentityId: 'srv_kept',
            addressSelection: {
                serverIdentityId: 'srv_kept', enteredUrl: 'http://127.0.0.1:53288',
                canonicalServerUrl: 'https://advertised.example.test:53443', useCanonical: false,
            },
        };
        profiles.set('server-state-v1', JSON.stringify(state));
        resetServerProfilesRuntimeForTests();
        const screen = await renderDraft();
        const row = screen.findByTestId('settings.homes.groupDraft.member.home-b')!;
        const subtitles = row.findAll((node) => typeof node.props?.children === 'string').map((node) => node.props.children as string);
        expect(subtitles.some((text) => text.includes('127.0.0.1:53288'))).toBe(true);
        expect(subtitles.some((text) => text.includes('advertised.example.test'))).toBe(false);
    });

    it('leaves the generic creation title to phone navigation and retains a named draft identity', async () => {
        const screen = await renderDraft(true);
        const headingTexts = () => screen.root.findAll((node) =>
            typeof node.type === 'string' && node.props.accessibilityRole === 'header',
        ).flatMap((node) => node.props.children);
        expect(headingTexts()).not.toContain('addFlows.newGroup');
        expect(screen.findAllByProps({ children: 'server.addServerGroupSubtitle' }).length).toBeGreaterThan(0);
        await act(async () => screen.changeTextByTestId('settings.homes.groupDraft.name', 'Build fleet'));
        expect(headingTexts()).toContain('Build fleet');
        await act(async () => screen.changeTextByTestId('settings.homes.groupDraft.name', '   '));
        expect(headingTexts()).not.toContain('addFlows.newGroup');
    });

    it('renames an existing group inline, keeping a cancelled draft out of persistence', async () => {
        const reportError = console.error;
        // React reports passive-effect loops without stopping them; make its own
        // diagnostic fail this regression rather than letting act spin forever.
        const renderErrors = vi.spyOn(console, 'error').mockImplementation((message, ...args: unknown[]) => {
            if (typeof message === 'string' && message.includes('Maximum update depth exceeded')) {
                throw new Error(message);
            }
            reportError(message, ...args);
        });
        try {
            const profiles = new MMKV({ id: scopedStorageId('server-profiles', process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE!) });
            const state = JSON.parse(profiles.getString('server-state-v1')!);
            state.homeViewState.groups = [
                { id: 'group-a', name: 'Original', serverIds: ['home-a'], presentation: 'grouped' },
                { id: 'group-b', name: 'Other', serverIds: ['home-b'], presentation: 'grouped' },
            ];
            profiles.set('server-state-v1', JSON.stringify(state));
            const { HomeGroupPage } = await import('./HomeGroupPage');
            const { HomesCollectionProvider } = await import('./HomesCollection');
            const screen = await renderScreen(<HomesCollectionProvider><HomeGroupPage groupId="group-a" /></HomesCollectionProvider>);
            const openRename = async () => {
                // Native portals do not mount their menu rows in this renderer; drive the real
                // dropdown's public selection event without replacing its menu/action logic.
                const menu = screen.findAllByProps({ testID: 'settings.homes.group.menu' })
                    .find((node) => typeof node.props.onSelect === 'function');
                expect(menu).toBeDefined();
                await act(async () => { await menu!.props.onSelect('rename'); });
            };
            await openRename();
            const field = screen.findByTestId('settings.homes.group.name');
            expect(field).not.toBeNull();
            await act(async () => { field!.props.onChangeText('Cancelled'); });
            await screen.pressByTestIdAsync('settings.homes.group.name.cancel');
            expect(JSON.parse(profiles.getString('server-state-v1')!).homeViewState.groups[0].name).toBe('Original');
            await openRename();
            await act(async () => { screen.findByTestId('settings.homes.group.name')!.props.onChangeText(' Renamed '); });
            await screen.pressByTestIdAsync('settings.homes.group.name.save');
            expect(JSON.parse(profiles.getString('server-state-v1')!).homeViewState.groups[0].name).toBe('Renamed');
            await openRename();
            await act(async () => { screen.findByTestId('settings.homes.group.name')!.props.onChangeText('Do not apply to another group'); });
            await screen.update(<HomesCollectionProvider><HomeGroupPage groupId="group-b" /></HomesCollectionProvider>);
            expect(screen.findByTestId('settings.homes.group.name') === null).toBe(true);
            expect(JSON.parse(profiles.getString('server-state-v1')!).homeViewState.groups[1].name).toBe('Other');
        } finally {
            renderErrors.mockRestore();
        }
    });

    async function renderGroup(serverIds: readonly string[]) {
        const profiles = new MMKV({ id: scopedStorageId('server-profiles', process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE!) });
        const state = JSON.parse(profiles.getString('server-state-v1')!);
        state.homeViewState.groups = [{ id: 'group-a', name: 'Fleet', serverIds, presentation: 'grouped' }];
        profiles.set('server-state-v1', JSON.stringify(state));
        const { HomeGroupPage } = await import('./HomeGroupPage');
        const { HomesCollectionProvider } = await import('./HomesCollection');
        const screen = await renderScreen(<HomesCollectionProvider><HomeGroupPage groupId="group-a" /></HomesCollectionProvider>);
        const press = (testID: string) => screen.findAllByProps({ testID })
            .find((node) => typeof node.props.onPress === 'function')!.props.onPress();
        return { press, savedGroup: () => JSON.parse(profiles.getString('server-state-v1')!).homeViewState.groups[0] };
    }

    it('keeps every change made to a group before the page has shown the first one', async () => {
        const { press, savedGroup } = await renderGroup(['home-a']);
        await act(async () => {
            press('server-group-member-home-b');
            press('server-group-member-home-c');
            press('server-group-presentation:flat-with-badge');
        });
        expect(savedGroup()).toMatchObject({ serverIds: ['home-a', 'home-b', 'home-c'], presentation: 'flat-with-badge' });
    });

    it('refuses to remove the last Home when both are pressed in quick succession', async () => {
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.alert).mockClear();
        const { press, savedGroup } = await renderGroup(['home-a', 'home-b']);
        await act(async () => {
            press('server-group-member-home-a');
            press('server-group-member-home-b');
        });
        expect(savedGroup().serverIds).toEqual(['home-b']);
        expect(Modal.alert).toHaveBeenCalledWith('common.error', 'server.serverGroupMustHaveServer');
    });

    it('honors an explicit empty seed instead of selecting the Home in use', async () => {
        routes.state.router.setParams({ groupServerIds: '[]' });
        const screen = await renderDraft();
        expect(screen.findByTestId('settings.homes.groupDraft.member.home-a')?.props['aria-checked']).toBe(false);
        expect(screen.findByTestId('settings.homes.groupDraft.member.home-b')?.props['aria-checked']).toBe(false);
    });

    it('seeds only a bare draft from the Home in use', async () => {
        const screen = await renderDraft();
        expect(screen.findByTestId('settings.homes.groupDraft.member.home-a')?.props['aria-checked']).toBe(true);
        expect(screen.findByTestId('settings.homes.groupDraft.member.home-b')?.props['aria-checked']).toBe(false);
    });

    it('takes a requested seed once without overwriting membership edits', async () => {
        routes.state.router.setParams({ groupServerIds: '["home-a","home-b","home-b"]' });
        const screen = await renderDraft();
        await screen.pressByTestIdAsync('settings.homes.groupDraft.member.home-b');
        routes.state.router.setParams({ groupServerIds: '["home-b","home-c"]' });
        const { HomeGroupPage } = await import('./HomeGroupPage');
        const { HomesCollectionProvider } = await import('./HomesCollection');
        await screen.update(<HomesCollectionProvider><HomeGroupPage groupId={null} /></HomesCollectionProvider>);
        expect(screen.findByTestId('settings.homes.groupDraft.member.home-a')?.props['aria-checked']).toBe(true);
        expect(screen.findByTestId('settings.homes.groupDraft.member.home-b')?.props['aria-checked']).toBe(false);
        expect(screen.findByTestId('settings.homes.groupDraft.member.home-c')?.props['aria-checked']).toBe(false);
    });

    /** The page Expo opens for a Homes address, from the route files on disk. */
    async function openHomesAddress(address: string) {
        const directory = resolve(import.meta.dirname, '../../../../app/(app)/settings/server');
        const files = readdirSync(directory, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.tsx'));
        const page = { default: () => null };
        const context = Object.assign(() => page, {
            keys: () => files.map((file) => `./settings/server/${file.replaceAll('\\', '/')}`),
            resolve: (id: string) => id,
            id: 'homes-addresses',
        }) as unknown as RequireContext;
        const inventory = getRoutes(context, { skipGenerated: true, importMode: 'sync' });
        if (!inventory) throw new Error('Expo found no Homes routes');
        type Route = { name: string; params?: object; state?: { routes: Route[] } };
        let route = (getStateFromPath(address, getNavigationConfig(inventory, true, { sitemap: false, notFound: false })) as Route['state'])?.routes.at(-1);
        const names: string[] = [];
        for (; route; route = route.state?.routes.at(-1)) {
            if (route.name !== '__root') names.push(route.name);
            if (!route.state) routes.state.router.setParams({ ...route.params });
        }
        const file = names.join('/').replace(/^settings\/server\//, '');
        const { WorkspaceRouteBody } = await import(/* @vite-ignore */ resolve(directory, `${file}.tsx`)) as { WorkspaceRouteBody: React.ComponentType };
        const { HomesCollectionProvider } = await import('./HomesCollection');
        return renderScreen(<HomesCollectionProvider><WorkspaceRouteBody /></HomesCollectionProvider>);
    }

    it.each(['new', 'draft'])('opens, renames and changes a saved group with the id "%s"', async (id) => {
        const { homeGroupCollectionHref } = await import('./homeCollectionModel');
        const profiles = new MMKV({ id: scopedStorageId('server-profiles', process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE!) });
        const state = JSON.parse(profiles.getString('server-state-v1')!);
        state.homeViewState.groups = [{ id, name: 'Kept', serverIds: ['home-a'], presentation: 'grouped' }];
        profiles.set('server-state-v1', JSON.stringify(state));
        const savedGroups = () => JSON.parse(profiles.getString('server-state-v1')!).homeViewState.groups;

        const screen = await openHomesAddress(homeGroupCollectionHref(id));
        expect(screen.findByTestId('settings.homes.group.header')).not.toBeNull();
        const menu = screen.findAllByProps({ testID: 'settings.homes.group.menu' }).find((node) => typeof node.props.onSelect === 'function');
        await act(async () => { await menu!.props.onSelect('rename'); });
        await act(async () => { screen.findByTestId('settings.homes.group.name')!.props.onChangeText('Renamed'); });
        await screen.pressByTestIdAsync('settings.homes.group.name.save');
        await act(async () => { screen.findAllByProps({ testID: 'server-group-member-home-b' })
            .find((node) => typeof node.props.onPress === 'function')!.props.onPress(); });
        expect(savedGroups()).toEqual([expect.objectContaining({ id, name: 'Renamed', serverIds: ['home-a', 'home-b'] })]);
    });

    it('opens an empty draft at the address of a new group', async () => {
        const { HOMES_GROUP_NEW_ROUTE } = await import('./homeCollectionModel');
        const screen = await openHomesAddress(HOMES_GROUP_NEW_ROUTE);
        expect(screen.findByTestId('settings.homes.groupDraft.name')?.props.value).toBe('');
        expect(screen.findByTestId('settings.homes.group.header')).toBeNull();
    });

    it('keeps the group name associated with its persistent label', async () => {
        const screen = await renderDraft();
        expect(screen.findByTestId('settings.homes.groupDraft.name')?.props).toMatchObject({
            accessibilityLabelledBy: 'settings-homes-group-name-label',
        });
    });
});
