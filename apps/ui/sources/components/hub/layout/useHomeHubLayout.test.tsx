import * as React from 'react';
// IndexedDB is the browser persistence boundary; keep Sync and the real Home writer intact.
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getHomeHubDefaultLayoutV1 } from '@happier-dev/protocol/home';
import { createDeferred, renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import { t } from '@/text';
import { widgetInstalledPackage, widgetProjectionOf } from '@/dev/testkit/fixtures/pluginWidgetProjectionFixtures';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';

installSettingsViewCommonModuleMocks({ storage: 'real' });
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { useHomeHubLayout, useHomeHubLayoutReading } = await import('./useHomeHubLayout');
const { useHomeHubArtifactLayout, useHomeHubBuiltinWidgetShown } = await import('./useHomeHubArtifactLayout');
const { useHomeSetupDismissals } = await import('./useHomeSetupDismissals');
const { readPresentationNotices, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let restoreActionLoader: (() => void) | undefined;
afterEach(async () => {
    standardCleanup();
    pluginUiProjection = EMPTY_PLUGIN_UI_PROJECTION;
    retirePresentationNotice();
    await connection?.dispose();
    connection = undefined;
    restoreActionLoader?.();
    restoreActionLoader = undefined;
});

let pluginUiProjection: PluginUiProjectionModel = EMPTY_PLUGIN_UI_PROJECTION;
function AccountShell({ children }: React.PropsWithChildren) {
    return <InjectedAuthProvider credentials={connection!.credentials}>
        <AppShellPluginUiProjectionValueProvider value={{ pluginUiProjection, pluginBrowserProjection: null,
            phase: 'current', interactionEnabled: true, machineId: null, serverId: connection!.home.id, platform: 'web',
            accountLifetime: captureActiveServerAccountScopeLifetime(), clientExecutableActivation: { status: 'ready' },
            reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {} }}>
            {children}
        </AppShellPluginUiProjectionValueProvider>
    </InjectedAuthProvider>;
}

describe('Home widget words', () => {
    it('does not count a widget inside a hidden group as carrying a Home setup step', async () => {
        const artifact = createHomeHubArtifactHttpBoundary('account-a');
        artifact.seed({ v: 1, order: ['usage-group'], hidden: ['usage-group'], items: [{
            kind: 'group', id: 'usage-group', width: 'full', frameStyle: 'card', dividers: 'hairline',
            children: [{ kind: 'widget', instance: { v: 1, id: 'capacity', definition: { kind: 'builtin', id: 'usage_capacity' }, bindings: {} } }],
        }] });
        restoreActionLoader = await installRealActionExecutorModuleLoader();
        connection = await restoreServerAccountForTest({
            serverUrl: 'https://home-hidden-widget-group.test', accountId: 'account-a', request: artifact.request,
        });
        const scope = { serverId: connection.home.id, accountId: 'account-a' };
        storage.setState({ isDataReady: true, profileScope: scope, settingsScope: scope });
        const hook = await renderHook(() => ({
            layout: useHomeHubLayout(),
            shown: useHomeHubBuiltinWidgetShown('usage_capacity'),
        }), { wrapper: AccountShell });

        await vi.waitFor(() => expect(hook.getCurrent().layout.status).toBe('ready'));
        expect(hook.getCurrent().shown).toBe(false);
        await act(async () => { await hook.getCurrent().layout.setHidden('usage-group', false); });
        expect(hook.getCurrent().shown).toBe(true);
    });

    it("shows a placed plugin widget's choices in the plugin's own words, also under a given name", async () => {
        const surface = { pluginId: 'acme.review', localId: 'triage' };
        const model = widgetProjectionOf([{ ...surface, target: 'app', headerInputPath: 'view',
            inputs: { fields: [{ path: 'view', title: 'View', contextMode: 'own', widget: 'select',
                options: [{ value: 'needsYou', label: 'Needs you', labelKey: 'view.needsYou' }] }] },
            inputSchema: { type: 'object', properties: { view: { enum: ['needsYou'] } }, additionalProperties: false },
        }], { 'acme.review': widgetInstalledPackage('acme.review', 'Review') });
        pluginUiProjection = { ...model, translationsByPluginId: { 'acme.review': { resourceIdsByLocale: { en: 'words' } } } } as unknown as PluginUiProjectionModel;
        const { createPluginUiTranslationRuntime, PluginUiTranslationRuntimeProvider } = await import('@/sync/domains/plugins/ui/i18n');
        const runtime = createPluginUiTranslationRuntime({ projection: pluginUiProjection,
            readResourceBytes: async () => new TextEncoder().encode(JSON.stringify({ 'view.needsYou': 'Waiting for you' })) });
        const copy = (id: string, displayName?: string) => ({ kind: 'widget' as const, instance: { v: 1 as const, id, ...(displayName ? { displayName } : {}),
            definition: { kind: 'installed' as const, surface }, bindings: {} } });
        const artifact = createHomeHubArtifactHttpBoundary('account-a');
        artifact.seed({ v: 1, items: [copy('plain'), copy('named', 'My reviews')], order: ['start', 'plain', 'named'], hidden: [] });
        connection = await restoreServerAccountForTest({ serverUrl: 'https://home-widget-words.test', accountId: 'account-a', request: artifact.request });
        const scope = { serverId: connection.home.id, accountId: 'account-a' };
        storage.setState({ isDataReady: true, profileScope: scope, settingsScope: scope });
        const hook = await renderHook(useHomeHubLayout, { wrapper: ({ children }: React.PropsWithChildren) =>
            <AccountShell><PluginUiTranslationRuntimeProvider runtime={runtime}>{children}</PluginUiTranslationRuntimeProvider></AccountShell> });
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
        await vi.waitFor(() => expect(hook.getCurrent().sections.flatMap(section => section.kind === 'widget'
            ? [section.widget?.inputs?.fields[0]?.options?.[0]?.label] : [])).toEqual(['Waiting for you', 'Waiting for you']));
        const shown = hook.getCurrent().sections;
        await hook.rerender();
        expect(hook.getCurrent().sections).toBe(shown);
        runtime.dispose();
    });
});

describe('Home layout write feedback without Sections', () => {
    it('offers the Account layout retry after a setup dismissal fails', async () => {
        const artifact = createHomeHubArtifactHttpBoundary('account-a');
        artifact.seed(getHomeHubDefaultLayoutV1());
        let refuseWrite = true;
        restoreActionLoader = await installRealActionExecutorModuleLoader();
        connection = await restoreServerAccountForTest({
            serverUrl: 'https://home-setup-dismissal-retry.test', accountId: 'account-a',
            request: async (url, init) => {
                if (refuseWrite && init?.method === 'POST' && new URL(String(url)).pathname.startsWith('/v1/artifacts')) {
                    return Response.json({ error: 'forbidden' }, { status: 403 });
                }
                return artifact.request(url, init);
            },
        });
        const scope = { serverId: connection.home.id, accountId: 'account-a' };
        storage.setState({ isDataReady: true, profileScope: scope, settingsScope: scope });
        const hook = await renderHook(useHomeSetupDismissals, { wrapper: AccountShell });
        await vi.waitFor(() => expect(hook.getCurrent().hasSnapshot).toBe(true));
        await act(async () => { await hook.getCurrent().dismiss('askHappier'); });

        expect(artifact.layout().hidden).not.toContain('setup:askHappier');
        const notice = readPresentationNotices().find(entry => entry.key.startsWith('home-layout-write:'));
        expect(notice?.undo).toBeDefined();
        refuseWrite = false;
        await act(async () => { notice!.undo!.run(); });
        await vi.waitFor(() => expect(artifact.layout().hidden).toContain('setup:askHappier'));
    });

    it('keeps saved Get set up dismissals stable without a render-time JSON round trip', async () => {
        const artifact = createHomeHubArtifactHttpBoundary('account-a');
        artifact.seed({ ...getHomeHubDefaultLayoutV1(), hidden: ['setup:addPhone'] });
        restoreActionLoader = await installRealActionExecutorModuleLoader();
        connection = await restoreServerAccountForTest({
            serverUrl: 'https://home-setup-dismissals.test', accountId: 'account-a', request: artifact.request,
        });
        const scope = { serverId: connection.home.id, accountId: 'account-a' };
        storage.setState({ isDataReady: true, profileScope: scope, settingsScope: scope, artifacts: {} });
        const stringify = vi.spyOn(JSON, 'stringify');
        const parse = vi.spyOn(JSON, 'parse');
        let cost: number[];
        try {
            const hook = await renderHook(useHomeSetupDismissals, { wrapper: AccountShell });
            await vi.waitFor(() => expect(hook.getCurrent().hidden.has('addPhone')).toBe(true));
            const hidden = hook.getCurrent().hidden;
            await hook.rerender();
            expect(hook.getCurrent().hidden).toBe(hidden);

            await act(async () => { await hook.getCurrent().dismiss('askHappier'); });
            await vi.waitFor(() => expect(hook.getCurrent().hidden.has('askHappier')).toBe(true));
            expect(artifact.layout().hidden).toEqual(['setup:addPhone', 'setup:askHappier']);
            await hook.unmount();
            const reopened = await renderHook(useHomeSetupDismissals, { wrapper: AccountShell });
            expect([...reopened.getCurrent().hidden]).toEqual(['addPhone', 'askHappier']);
            cost = [
                stringify.mock.calls.filter(([value]) => Array.isArray(value) && value[0] === 'addPhone').length,
                parse.mock.calls.filter(([value]) => value === '["addPhone"]' || value === '["addPhone","askHappier"]').length,
            ];
        } finally {
            stringify.mockRestore();
            parse.mockRestore();
        }
        expect(cost).toEqual([0, 0]);
    });

    it('withholds default placement until the first Account layout read settles', async () => {
        const artifact = createHomeHubArtifactHttpBoundary('account-a');
        artifact.seed({ v: 1, items: [], order: ['attention', 'automations', 'start'], hidden: ['setup', 'reviews'] });
        const read = createDeferred<void>();
        connection = await restoreServerAccountForTest({ serverUrl: 'https://home-layout-hydration.test', accountId: 'account-a', request: async (url, init) => {
            if (new URL(String(url)).pathname === `/v1/artifacts/${artifact.artifactId}`) await read.promise;
            return artifact.request(url, init);
        } });
        const scope = { serverId: connection.home.id, accountId: 'account-a' };
        storage.setState({ isDataReady: true, profileScope: scope, settingsScope: scope });
        try {
            const hook = await renderHook(useHomeHubLayout, { wrapper: AccountShell });
            expect(hook.getCurrent().sections).toEqual([]);
            expect(hook.getCurrent().order).toEqual([]);
            expect(hook.getCurrent()).toMatchObject({ status: 'loading', hasSnapshot: false });
            await act(async () => { read.resolve(); });
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
            expect(hook.getCurrent()).toMatchObject({ hasSnapshot: true });
            expect(hook.getCurrent().sections.filter(section => !section.hidden).map(section => section.id))
                .toEqual(['attention', 'automations', 'start']);
        } finally { read.resolve(); }
    });

    it.each([false, true])('loads a fresh mount after Account activation without changing Profile scope (Session index ready: %s)', async isDataReady => {
        const artifact = createHomeHubArtifactHttpBoundary('account-a');
        artifact.seed({ v: 1, items: [], order: ['setup'], hidden: ['setup'] });
        const bootstrap = createDeferred<void>();
        // Keep core Sync pending at its HTTP boundary: it otherwise publishes
        // Session readiness after its first failed Session-list attempt.
        connection = await restoreServerAccountForTest({ serverUrl: 'https://home-fresh-mount.test', accountId: 'account-a', request: async (url, init) => {
            if (!isDataReady && new URL(String(url)).pathname === '/v2/account/settings') await bootstrap.promise;
            return artifact.request(url, init);
        } });
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const snapshot = getActiveServerSnapshot();
        const scope = { serverId: connection.home.id, accountId: 'account-a' };
        storage.setState({ isDataReady, profileScope: scope, settingsScope: scope });
        publishAppliedActiveServerSnapshot(snapshot, false);
        try {
            const hook = await renderHook(useHomeHubArtifactLayout, { wrapper: AccountShell });
            expect(hook.getCurrent().hasSnapshot).toBe(false);
            await act(async () => { publishAppliedActiveServerSnapshot(snapshot); });
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
            expect(storage.getState().isDataReady).toBe(isDataReady);
            expect(hook.getCurrent().layout).toMatchObject({ order: ['setup'], hidden: ['setup'] });
        } finally {
            bootstrap.resolve();
        }
    });

    it.each([
        ['HTTP permission refusal', null, null],
        ['Chromium fetch rejection', 'Failed to fetch', 'errors.networkError'],
        ['WebKit fetch rejection', 'Load failed', 'errors.networkError'],
    ] as const)('presents a %s and retries the queue-owned intent through its notice', async (_case, fetchError, copyKey) => {
        const artifact = createHomeHubArtifactHttpBoundary('account-a');
        artifact.seed({ v: 1, items: [], order: ['setup'], hidden: ['setup'] });
        let failWrite = true;
        let refusedWrites = 0;
        restoreActionLoader = await installRealActionExecutorModuleLoader();
        connection = await restoreServerAccountForTest({ serverUrl: 'https://home-page-write.test', accountId: 'account-a', request: async (url, init) => {
            if (failWrite && init?.method === 'POST' && new URL(String(url)).pathname.startsWith('/v1/artifacts')) {
                refusedWrites++;
                if (fetchError) throw new TypeError(fetchError);
                return Response.json({ error: 'forbidden' }, { status: 403 });
            }
            return artifact.request(url, init);
        } });
        const scope = { serverId: connection.home.id, accountId: 'account-a' };
        storage.setState({ isDataReady: true, profileScope: scope, settingsScope: scope });
        const hook = await renderHook(useHomeHubLayout, { wrapper: AccountShell });
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
        await act(async () => { await expect(hook.getCurrent().reset()).rejects.toBeInstanceOf(Error); });
        expect(refusedWrites).toBeGreaterThan(0);
        expect(hook.getCurrent().status).toBe('error');
        expect(artifact.layout()).toMatchObject({ order: ['setup'], hidden: ['setup'] });
        const layoutNotice = () => readPresentationNotices().find(notice => notice.key.startsWith('home-layout-write:'));
        expect(layoutNotice()).toMatchObject({ severity: 'error', message: copyKey ? t(copyKey) : expect.any(String), undo: { label: t('common.retry'), run: expect.any(Function) } });
        // The real shared notice host retires its current notice immediately after activating Retry.
        const firstNotice = layoutNotice()!;
        await act(async () => { firstNotice.undo!.run(); retirePresentationNotice(firstNotice.key); });
        await vi.waitFor(() => expect(layoutNotice()).toMatchObject({ severity: 'error', undo: { run: expect.any(Function) } }));
        await act(async () => { await expect(hook.getCurrent().setHidden('setup', false)).rejects.toBeInstanceOf(Error); });
        expect(artifact.layout().hidden).toEqual(['setup']);
        await act(async () => { await expect(hook.getCurrent().reset()).rejects.toBeInstanceOf(Error); });
        failWrite = false;
        await act(async () => { layoutNotice()!.undo!.run(); });
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
        expect(artifact.layout()).toEqual(getHomeHubDefaultLayoutV1());
        expect(layoutNotice()).toBeUndefined();
    });
});

// Approval rows without a Home-layout reference must not acquire the Account layout.
it('leaves the Home layout read dormant for an unrelated approval reference', async () => {
    const artifact = createHomeHubArtifactHttpBoundary('account-a');
    let layoutReads = 0;
    connection = await restoreServerAccountForTest({ serverUrl: 'https://disabled-layout-reading.test', accountId: 'account-a',
        request: async (url, init) => {
            if (new URL(String(url)).pathname === `/v1/artifacts/${artifact.artifactId}`) layoutReads++;
            return artifact.request(url, init);
        } });
    const initialReads = layoutReads;
    const hook = await renderHook(() => useHomeHubLayoutReading(false), { wrapper: AccountShell });
    expect(hook.getCurrent().sections).toEqual([]);
    expect(layoutReads - initialReads).toBe(0);
    await hook.unmount();
});

it('keeps useVoiceSetupDismissed idle across unrelated Home layout edits and updates when setup:voice toggles', async () => {
    const { useVoiceSetupDismissed } = await import('@/voice/settings/setup/useVoiceSetupItem');
    const artifact = createHomeHubArtifactHttpBoundary('account-a');
    artifact.seed(getHomeHubDefaultLayoutV1());
    restoreActionLoader = await installRealActionExecutorModuleLoader();
    connection = await restoreServerAccountForTest({
        serverUrl: 'https://voice-setup-dismissal-isolation.test', accountId: 'account-a', request: artifact.request,
    });
    const scope = { serverId: connection.home.id, accountId: 'account-a' };
    storage.setState({ isDataReady: true, profileScope: scope, settingsScope: scope });

    let layoutApi!: ReturnType<typeof useHomeHubLayout>;
    let dismissalsApi!: ReturnType<typeof useHomeSetupDismissals>;
    let voiceDismissedRenders = 0;
    let voiceDismissedValue = false;
    function LayoutController() {
        layoutApi = useHomeHubLayout();
        dismissalsApi = useHomeSetupDismissals();
        return null;
    }
    function VoiceDismissedProbe() {
        voiceDismissedRenders += 1;
        voiceDismissedValue = useVoiceSetupDismissed();
        return null;
    }

    const { renderScreen } = await import('@/dev/testkit');
    const screen = await renderScreen(
        <AccountShell>
            <LayoutController />
            <VoiceDismissedProbe />
        </AccountShell>,
    );
    try {
        await vi.waitFor(() => expect(layoutApi.status).toBe('ready'));
        expect(voiceDismissedValue).toBe(false);
        const rendersAfterReady = voiceDismissedRenders;

        // Unrelated Home layout edits (hiding another section or another setup step) must NOT re-render useVoiceSetupDismissed.
        await act(async () => { await layoutApi.setHidden('setup', true); });
        await act(async () => { await dismissalsApi.dismiss('setup:machine'); });
        expect(voiceDismissedRenders).toBe(rendersAfterReady);
        expect(voiceDismissedValue).toBe(false);

        // Dismissing setup:voice MUST flip immediately, and restoring it MUST flip back.
        await act(async () => { await dismissalsApi.dismiss('setup:voice'); });
        expect(voiceDismissedValue).toBe(true);
        expect(voiceDismissedRenders).toBe(rendersAfterReady + 1);

        await act(async () => { await layoutApi.reset(); });
        expect(voiceDismissedValue).toBe(false);
        expect(voiceDismissedRenders).toBe(rendersAfterReady + 2);
    } finally {
        await screen.unmount();
    }
});
