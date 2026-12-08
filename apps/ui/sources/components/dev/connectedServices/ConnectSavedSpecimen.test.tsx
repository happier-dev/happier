/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness,
    installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-native', async () => {
    const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
    const { createRequire } = getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>('node:module');
    return await vi.importActual(createRequire(import.meta.url).resolve('react-native-web'));
});
vi.mock('@/text', async () => await vi.importActual('@/text'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('react-native-keyboard-controller', async () => ({ KeyboardAvoidingView: (await import('react-native')).View }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Unexpected Markdown in Connect'); },
}));

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { ConnectSavedSpecimen } = await import('./ConnectSavedSpecimen');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { ModalProvider } = await import('@/modal');
const { AppShellPluginUiProjectionValueProvider, useAppShellPluginUiProjection } =
    await import('@/components/appShell/plugins/AppShellPluginUiProjection');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { PROJECTION_CACHE } = await import('@/agents/backendCatalog/daemonMergedProjectionCache');
const { t } = await import('@/text');
// Match the loaded dev route: lazy sheet modules are already available before observing its rows.
await import('@/components/settings/connectedServices/setup/ConnectSheetContent');

afterEach(async () => { await standardCleanup(); await account.reset(); });

it('derives saved-row usage from isolated Agent declarations and retires its fixture under the app modal host', async () => {
    const scope = await account.restore({ machines: [], currentAccount: true, features: createRootLayoutFeaturesResponse({
        capabilities: { connectedServices: { qualifiedAccounts: { protocolVersion: 4 } } },
    }) });
    const lifetime = captureActiveServerAccountScopeLifetime();
    const existing = new Map(PROJECTION_CACHE);
    const container = document.createElement('div'); document.body.append(container);
    const root = createRoot(container);
    onTestFinished(async () => { await act(async () => root.unmount()); container.remove(); });
    function Host() {
        const current = useAppShellPluginUiProjection(value => value);
        return <InjectedAuthProvider credentials={null}><AppShellPluginUiProjectionValueProvider value={{ ...current,
            accountLifetime: lifetime, serverId: scope.serverId, machineId: null,
        }}><ConnectSavedSpecimen frame="teams" /></AppShellPluginUiProjectionValueProvider></InjectedAuthProvider>;
    }
    await act(async () => root.render(<ModalProvider />));
    await act(async () => root.render(<ModalProvider><Host /></ModalProvider>));
    const count = t('connectedServicesSetup.savedUsedBy', { count: 2 });
    await vi.waitFor(() => {
        for (const id of ['lab-personal', 'lab-studio']) {
            const row = document.querySelector(`[data-testid="connect-sheet:saved:${id}"]`);
            expect(row, document.body.textContent ?? '').not.toBeNull();
            expect(row?.textContent).toContain(count);
        }
    });
    await act(async () => root.render(<ModalProvider />));
    for (const [key, value] of existing) expect(PROJECTION_CACHE.get(key)).toBe(value);
    expect([...PROJECTION_CACHE.keys()].filter(key => key.includes('connect-saved-specimen'))).toEqual([]);
});
