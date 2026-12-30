/** @vitest-environment jsdom */
import * as React from 'react';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness,
    installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock());
vi.mock('react-native-reanimated', async () =>
    (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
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
        capabilities: { connectedServices: { credentialDelete: { revisionGuard: false }, qualifiedAccounts: { protocolVersion: 4 } } },
    }) });
    const lifetime = captureActiveServerAccountScopeLifetime();
    const { storage } = await import('@/sync/domains/state/storage');
    const savedAccount = QualifiedConnectedAccountProfileV4Schema.parse({
        ref: { service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }, accountId: 'real-vercel' },
        status: 'connected', authenticationModeId: 'token', configurationReady: true, configurationRevision: null,
        revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
    });
    const accounts = [savedAccount];
    storage.getState().applyProfile({ ...storage.getState().profile, connectedAccountsV4: accounts });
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
    expect(storage.getState().profile.connectedAccountsV4.map(account => account.ref.accountId)).toEqual(['real-vercel']);
    for (const [key, value] of existing) expect(PROJECTION_CACHE.get(key)).toBe(value);
    expect([...PROJECTION_CACHE.keys()].filter(key => key.includes('connect-saved-specimen'))).toEqual([]);
});

it.each(['empty', 'teams'] as const)('finishes fixture setup in the %s frame without saving a credential', async frame => {
    const scope = await account.restore({ machines: [], currentAccount: true, features: createRootLayoutFeaturesResponse({
        capabilities: { connectedServices: { credentialDelete: { revisionGuard: false }, qualifiedAccounts: { protocolVersion: 4 } } },
    }) });
    const lifetime = captureActiveServerAccountScopeLifetime();
    const { storage } = await import('@/sync/domains/state/storage');
    const before = storage.getState().profile.connectedAccountsV4;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    onTestFinished(async () => { await act(async () => root.unmount()); container.remove(); });
    function Host() {
        const current = useAppShellPluginUiProjection(value => value);
        return <InjectedAuthProvider credentials={null}><AppShellPluginUiProjectionValueProvider value={{ ...current,
            accountLifetime: lifetime, serverId: scope.serverId, machineId: null,
        }}><ConnectSavedSpecimen frame={frame} /></AppShellPluginUiProjectionValueProvider></InjectedAuthProvider>;
    }
    const control = <Element extends HTMLElement = HTMLElement>(id: string) =>
        document.querySelector<Element>(`[data-testid="${id}"]`);
    const press = async (id: string) => {
        await vi.waitFor(() => expect(control(id), `${id} in ${document.body.textContent ?? ''}`).not.toBeNull());
        await act(async () => control(id)!.click());
    };
    await act(async () => root.render(<ModalProvider />));
    await act(async () => root.render(<ModalProvider><Host /></ModalProvider>));
    if (frame === 'teams') await press('connect-sheet:mode:new');
    await press('connected-service-setup:method:token');
    const token = control<HTMLInputElement>('connected-account-manual:token');
    expect(token).not.toBeNull();
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(token, 'specimen-only');
        token!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submit = 'connected-account-manual:submit';
    expect(control(submit)).not.toBeNull();
    expect(control(submit)!.getAttribute('aria-disabled')).not.toBe('true');
    await press(submit);
    await vi.waitFor(() => expect(control('connect-sheet')).toBeNull());
    expect(storage.getState().profile.connectedAccountsV4).toEqual(before);
    expect(account.home.requests.filter(request => request.method !== 'GET' && request.path.startsWith('/v4/connect/qualified'))).toEqual([]);
});
