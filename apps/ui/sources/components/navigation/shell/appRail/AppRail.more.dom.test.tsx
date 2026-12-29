/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { useRouter } from 'expo-router';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

// Keep the rail, DropdownMenu, IconButton and HappierPressable real. Native
// styling, routing and the web/native package adapters are platform boundaries.
vi.mock('react-native', async () => vi.importActual<typeof import('react-native-web')>('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/' }).module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('@/utils/web/reactDomCjs', async () => {
    const dom = await import('react-dom');
    return { requireReactDOM: () => dom };
});

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { InboxSummaryProvider } from '@/hooks/inbox/useInboxSummary';
import { AppShellPluginUiProjectionProvider } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { resolveCompactAppDestinations } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { getStorage } from '@/sync/domains/state/storage';
import { navigationPlacementPatch, StoredNavigationSurfacePlacementsV1Schema } from '@/sync/domains/settings/navigationPlacement';
import { clearPluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';
import { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1, PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { projectBundledPluginUiDeclaration, projectBundledPluginUiFirstPaintDeclaration } from '../../../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';
import { AppRail, AppRailSurface } from './AppRail';
import { buildAppRailEntries } from './appRailModel';

describe('AppRail More activation through DropdownMenu', () => {
    it('opens Database and Design from a cold More menu without loading their pages on Home', async () => {
        const [databasePlugin, designPlugin] = await Promise.all([
            import('@happier-dev/plugins-database-workbench/manifest'),
            import('@happier-dev/plugins-design/manifest'),
        ]);
        const routes = [
            { title: 'Database', manifest: databasePlugin.manifest, viewId: 'database-workbench',
                packageName: '@happier-dev/plugins-database-workbench', artifactId: 'database-workbench-native' },
            { title: 'Design', manifest: designPlugin.manifest, viewId: 'design-home',
                packageName: '@happier-dev/plugins-design', artifactId: 'design-home-native' },
        ];
        const loadDeclaration = vi.fn(async () => { throw new Error('More needs only the declarations packaged for first paint'); });
        const declarations = await Promise.all(routes.map(async ({ manifest, packageName, artifactId }) => {
            const entry = `react-native/${artifactId}/entry.cjs.bundle`;
            const bytes = new TextEncoder().encode('exports.activate = () => {};');
            const artifactGraph = PluginUiArtifactsManifestEntryV2Schema.parse({
                artifactId,
                tier: 'reactNative',
                entry,
                digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: entry, bytes }]),
                files: [{ relativePath: entry, byteSize: bytes.byteLength, digest: computePluginUiArtifactSha256DigestV1(bytes) }],
                builtWith: { bundler: 'esbuild', version: '0.27.2' },
                executable: { exports: ['activate', 'renderSurface'] },
                hostUiApiRange: '^1.0.0',
            });
            const declaration = await projectBundledPluginUiDeclaration({
                manifest, packageName, packageVersion: manifest.version, artifactGraphs: [artifactGraph],
            });
            return { ...await projectBundledPluginUiFirstPaintDeclaration(declaration), loadDeclaration };
        }));
        const restoreDeclarations = installBundledPluginUiDeclarationsForTests(declarations);
        const locks = installWebLockManagerMock();
        const account = createProviderSettingsAccountHarness();
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const width = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1280);
        const height = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(577);
        window.dispatchEvent(new Event('resize'));
        const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 100, 36, 36));
        const router = useRouter();
        vi.mocked(router.navigate).mockClear();
        const locate = ({ manifest, viewId }: typeof routes[number]) =>
            document.querySelector<HTMLElement>(`[data-testid="app-rail-more:plugin:${manifest.id}:${viewId}"]`);
        const href = ({ manifest, viewId }: typeof routes[number]) => `/plugins/${manifest.id}/${viewId}`;
        try {
            const serverIdentityId = 'c4b807d5-11ce-4895-9520-b3fe349c2f80';
            const paths = PluginAvailabilityActionHttpPathsV1;
            const materializationsPath = paths['account.plugins.availability.materializations.read'];
            const intentCensus = { availabilityCursor: 1, pluginIds: [], intentReads: [], failedPluginIds: [] };
            await account.restore({
                accountId: 'fresh-more-account',
                currentAccount: true,
                machines: [],
                serverIdentityId,
                features: createRootLayoutFeaturesResponse({
                    features: { plugins: { enabled: true, ui: { enabled: true, hostedWeb: { enabled: true }, reactNativeBundles: { enabled: true } } } },
                    capabilities: { serverIdentity: { serverIdentityId } },
                }),
                httpAnswers: {
                    [`POST ${materializationsPath}`]: {
                        body: { availabilityCursor: 1, snapshots: [], inventoryComplete: true, intentCensus },
                    },
                    [`POST ${paths['account.plugins.availability.intents.list']}`]: { body: intentCensus },
                },
            });
            const credentials = await TokenStorage.getCredentials();
            expect(credentials).not.toBeNull();
            await act(async () => root.render(<InjectedAuthProvider credentials={credentials}><InboxSummaryProvider>
                <AppShellPluginUiProjectionProvider><AppRail /></AppShellPluginUiProjectionProvider>
            </InboxSummaryProvider></InjectedAuthProvider>));
            const trigger = container.querySelector<HTMLElement>('[data-testid="app-rail-more.trigger"]')!;
            const countCensusReads = () => account.home.requests.filter(request => request.path.split('?')[0] === materializationsPath).length;
            expect(countCensusReads()).toBe(0);
            for (const route of routes) {
                await act(async () => { trigger.click(); });
                const row = await vi.waitFor(() => {
                    expect(trigger.getAttribute('aria-expanded')).toBe('true');
                    const found = locate(route);
                    expect(found?.getAttribute('aria-label')).toBe(route.title);
                    return found!;
                });
                await act(async () => { row.click(); });
                await vi.waitFor(() => expect(router.navigate).toHaveBeenLastCalledWith(href(route)));
            }
            expect(countCensusReads()).toBe(1);
            expect(loadDeclaration).not.toHaveBeenCalled();
            expect(container.querySelector('iframe')).toBeNull();
        } finally {
            await act(async () => root.unmount());
            container.remove();
            clearPluginAccountAvailabilityProjection();
            await account.reset();
            locks.restore();
            restoreDeclarations();
            bounds.mockRestore();
            width.mockRestore();
            height.mockRestore();
        }
    });

    it('activates the Inbox link with Space exactly once', async () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const onOpen = vi.fn();
        const entries = buildAppRailEntries(resolveCompactAppDestinations({ builtins: { inbox: true, externalSessions: false, workflows: false, friends: false }, pages: [] }));
        try {
            await act(async () => root.render(<InjectedAuthProvider credentials={null}><InboxSummaryProvider>
                <AppRailSurface entries={entries} activeId="inbox" onOpen={onOpen}
                    preferences={{ orderedIds: [], placements: { inbox: 'pinned' } }} renderFooter={() => null} />
            </InboxSummaryProvider></InjectedAuthProvider>));
            const inbox = container.querySelector<HTMLElement>('[data-testid="app-rail:inbox"]')!;
            await act(async () => {
                inbox.focus();
                inbox.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
                inbox.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }));
            });
            await vi.waitFor(() => expect(onOpen).toHaveBeenCalledOnce());
            expect(onOpen.mock.calls[0]?.[0].id).toBe('inbox');
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });
    it('marks More current when the active Machines destination is in its footer entries', async () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const entries = buildAppRailEntries(resolveCompactAppDestinations({
            builtins: { externalSessions: false, inbox: false, workflows: false, friends: false }, pages: [],
        }));
        const render = (activeId: string) => <InjectedAuthProvider credentials={null}><InboxSummaryProvider>
            <AppRailSurface entries={entries} activeId={activeId} onOpen={() => {}}
                preferences={{ orderedIds: [], placements: { 'app-rail-machines': 'overflow' } }}
                renderFooter={() => null} />
        </InboxSummaryProvider></InjectedAuthProvider>;
        try {
            await act(async () => root.render(render('machines')));
            const more = () => container.querySelector<HTMLElement>('[data-testid="app-rail-more.trigger"]');
            expect(more()?.getAttribute('aria-pressed')).toBe('true');
            expect(more()?.tabIndex).toBe(0);
            await act(async () => root.render(render('projects')));
            expect(more()?.getAttribute('aria-pressed')).toBe('false');
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });
    it.each(['projects', 'inbox'])('keeps one rail Tab stop on %s, visits overflow and footer with arrows, and activates only on Enter/Space', async (activeId) => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const onOpen = vi.fn();
        const entries = buildAppRailEntries(resolveCompactAppDestinations({
            builtins: { externalSessions: true, inbox: true, workflows: true, friends: true }, pages: [],
        }));
        try {
            await act(async () => root.render(<InjectedAuthProvider credentials={null}><InboxSummaryProvider>
                <AppRailSurface entries={entries} activeId={activeId} onOpen={onOpen}
                    preferences={{ orderedIds: [], placements: { projects: 'pinned', search: 'pinned', inbox: 'pinned', friends: 'overflow' } }}
                    renderFooter={item => <button data-testid={item.id}>{item.title}</button>} />
            </InboxSummaryProvider></InjectedAuthProvider>));
            const rail = container.querySelector<HTMLElement>('[data-testid="app-rail"]')!;
            const projects = rail.querySelector<HTMLElement>('[data-testid="app-rail:projects"]')!;
            const controls = () => Array.from(rail.querySelectorAll<HTMLElement>('button,[role="button"],[role="link"]'));
            const key = async (value: string) => act(async () => {
                document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
            });
            expect(controls().filter(control => control.tabIndex === 0)).toEqual([
                rail.querySelector(`[data-testid="app-rail:${activeId}"]`),
            ]);
            await act(async () => projects.focus());
            await key('End');
            expect(document.activeElement).toBe(controls().at(-1));
            await key('Home');
            expect(document.activeElement).toBe(controls()[0]);
            await key('ArrowDown');
            const visited = document.activeElement;
            expect(visited).toBe(controls()[1]);
            expect(onOpen).not.toHaveBeenCalled();
            expect(controls().filter(control => control.tabIndex === 0)).toEqual([visited]);
            await key('End');
            await key('ArrowDown');
            expect(document.activeElement).toBe(controls()[0]);
            await act(async () => {
                projects.focus();
                projects.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
                projects.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
                if (projects.tagName === 'BUTTON') projects.click();
            });
            expect(onOpen).toHaveBeenCalledOnce();
            onOpen.mockClear();
            const inbox = rail.querySelector<HTMLElement>('[data-testid="app-rail:inbox"]')!;
            expect(inbox.getAttribute('role')).toBe('link');
            await act(async () => inbox.focus());
            await key(' ');
            await act(async () => inbox.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true })));
            expect(onOpen).toHaveBeenCalledOnce();
            expect(onOpen.mock.calls[0]?.[0].id).toBe('inbox');
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });
    it.each(['pointer', 'Enter', ' '] as const)('opens and announces its menu with %s', async (input) => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const width = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1280);
        const height = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(577);
        window.dispatchEvent(new Event('resize'));
        const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 100, 36, 36));
        const entries = buildAppRailEntries(resolveCompactAppDestinations({
            builtins: { externalSessions: true, inbox: true, workflows: true, friends: true }, pages: [],
        }));
        try {
            await act(async () => {
                root.render(<InjectedAuthProvider credentials={null}><InboxSummaryProvider>
                    <AppRailSurface entries={entries} activeId={null} onOpen={() => {}}
                        preferences={{ orderedIds: [], placements: { projects: 'overflow' } }}
                        renderFooter={() => null} onCustomize={() => {}} />
                </InboxSummaryProvider></InjectedAuthProvider>);
            });
            const trigger = container.querySelector<HTMLElement>('[data-testid="app-rail-more.trigger"]');
            expect(trigger).not.toBeNull();
            expect(trigger!.getAttribute('aria-expanded')).toBe('false');
            await act(async () => {
                if (input === 'pointer') {
                    trigger!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
                    trigger!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
                    trigger!.click();
                } else {
                    trigger!.focus();
                    trigger!.dispatchEvent(new KeyboardEvent('keydown', { key: input, bubbles: true }));
                    trigger!.dispatchEvent(new KeyboardEvent('keyup', { key: input, bubbles: true }));
                    // jsdom does not synthesize native button activation from keys.
                    if (trigger!.tagName === 'BUTTON') trigger!.click();
                }
            });
            await vi.waitFor(() => {
                expect(trigger!.getAttribute('aria-expanded')).toBe('true');
                expect(document.querySelector('[data-testid="app-rail-more:projects"]')).not.toBeNull();
            });
        } finally {
            await act(async () => root.unmount());
            container.remove();
            bounds.mockRestore();
            width.mockRestore();
            height.mockRestore();
        }
    });

    it('navigates to Machines when the More menu selects its row by keyboard', async () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const width = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1280);
        const height = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(577);
        window.dispatchEvent(new Event('resize'));
        const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 100, 36, 36));
        const initialState = getStorage().getState();
        getStorage().getState().applyLocalSettings({
            navigationSurfacePlacementsV1: StoredNavigationSurfacePlacementsV1Schema.parse(navigationPlacementPatch('appRail', {
                orderedIds: ['app-rail-machines', 'app-rail-usage'],
                placements: { 'app-rail-machines': 'overflow', 'app-rail-usage': 'overflow' },
            })),
        }, { source: 'ui' });
        const router = useRouter();
        vi.mocked(router.navigate).mockClear();
        try {
            await act(async () => {
                root.render(<InjectedAuthProvider credentials={null}><InboxSummaryProvider>
                    <AppRail />
                </InboxSummaryProvider></InjectedAuthProvider>);
            });
            const trigger = container.querySelector<HTMLElement>('[data-testid="app-rail-more.trigger"]')!;
            await act(async () => { trigger.click(); });
            const frame = await vi.waitFor(() => {
                const found = document.querySelector<HTMLElement>('[data-testid="app-rail-more:app-rail-machines:scroll-frame"]');
                expect(found).not.toBeNull();
                return found!;
            });
            expect(frame.querySelector('[aria-label="settings.machines"]')).not.toBeNull();
            for (const id of ['app-rail-machines', 'app-rail-usage']) {
                const row = document.querySelector<HTMLElement>(`[data-testid="app-rail-more:${id}"]`);
                expect(row).not.toBeNull();
                expect(getComputedStyle(row!.parentElement!).alignSelf).toBe('stretch');
            }
            const key = (value: string) => frame.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
            await act(async () => { key('Home'); });
            await act(async () => { key('Enter'); });
            await vi.waitFor(() => {
                expect(router.navigate).toHaveBeenCalledExactlyOnceWith('/machines');
                expect(trigger.getAttribute('aria-expanded')).toBe('false');
            });
        } finally {
            await act(async () => root.unmount());
            container.remove();
            getStorage().setState(initialState, true);
            bounds.mockRestore();
            width.mockRestore();
            height.mockRestore();
        }
    });
});
