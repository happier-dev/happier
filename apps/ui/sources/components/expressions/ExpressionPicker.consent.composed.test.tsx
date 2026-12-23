import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createGifMediaSourceFixture } from '@/dev/testkit/fixtures/gifMediaSourceFixture';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getStorage } from '@/sync/domains/state/storageStore';
import { readAccountSettingsForScope } from '@/sync/domains/state/accountSettingsPersistence';
import { resolvePluginMediaSources } from '@/components/plugins/mediaSources/resolvePluginMediaSources';
import { createPluginSurfaceAccountActionServices } from '@/components/plugins/surfaces/pluginSurfaceAccountActionServices';
import * as klipy from '../../../../../packages/plugins/klipy/src/manifest';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/sessionOpsNetworkBoundary')).createSessionOpsSocketIoClientBoundary(importOriginal));

const { ExpressionPickerView } = await import('./ExpressionPicker');
afterEach(() => standardCleanup());

// ORCH Dec15 20:11: preserve the existing one-time picker decision when enforcing agent consent.
// This case should already pass before enforcement; it catches a setting-only correction.
it('Load once searches through the real handler and picks a GIF while the Account still asks for GIF permission', async () => {
    const network = await installSessionOpsNetworkBoundary();
    onTestFinished(() => network.dispose());
    // The projected daemon first supplies the declared Action schema over RPC;
    // replacing only execution leaves this earlier physical transport unanswered.
    network.setRpcResponder(async request => {
        if (request.method !== RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) throw new Error('Unexpected picker RPC');
        const localId = (request.payload as { qualifiedActionId: string }).qualifiedActionId.endsWith('/acquire')
            ? klipy.manifest.contributes.mediaSource[0]!.acquire : klipy.manifest.contributes.mediaSource[0]!.search;
        const declaration = klipy.manifest.contributes.actions.find(action => action.id === localId);
        if (!declaration) throw new Error('Missing installed GIF Action declaration');
        return { ok: true, inputSchema: declaration.inputSchema, outputSchema: declaration.resultSchema };
    });
    await network.addHome('https://gif-consent.test', 'viewer', { serverIdentityId: 'srv_gif_fixture' });
    const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://gif-consent.test',
        accountId: 'viewer', serverIdentityId: 'srv_gif_fixture', accountMode: 'plain', settings: { askBeforeLoadingExternalGifs: true } }],
        route: () => undefined });
    onTestFinished(() => home.dispose());
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the served Account lifetime');
    const fixture = createGifMediaSourceFixture({ pluginId: klipy.manifest.id, serverId: lifetime.scope.serverId });
    onTestFinished(() => fixture.cleanup());
    const bound = createPluginSurfaceAccountActionServices({ surface: 'ui', pluginId: klipy.manifest.id,
        occurrenceId: 'gif-1', accountLifetime: lifetime, signal: new AbortController().signal,
        sourceCustody: { kind: 'bundled_first_party', packagedRuntime: {
            kind: 'source_declaration', packageName: '@happier-dev/plugins-klipy',
        } }, isCurrent: () => true, execute: async () => { throw new Error('Unexpected nested Action'); } });
    onTestFinished(() => bound.dispose());
    const vendor = vi.fn<Parameters<typeof createPluginHttpFixture>[0]['request']>()
        .mockResolvedValue({ status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
            result: true, data: { data: [{ slug: 'hello', title: 'Hello', type: 'gif', file: {
                sm: { gif: { url: 'https://static.klipy.com/preview.gif' } },
                md: { gif: { url: 'https://static.klipy.com/media.gif' } },
            } }], current_page: 1, has_next: false },
        })) });
    const unused = (): never => { throw new Error('Unexpected plugin settings operation'); };
    const kit = await createPluginTestkit({ manifest: klipy.manifest, module: klipy, services: {
        homeMedia: bound.services.homeMedia, http: createPluginHttpFixture({ request: vendor }),
        // Plugin-owned key persistence is separate from the real core Account consent setting above.
        settings: { forScope: () => ({ get: vi.fn().mockResolvedValue('synthetic-personal-key'),
            snapshot: unused, describe: unused, set: unused, reset: unused, watch: unused }) },
    } });
    onTestFinished(() => kit.dispose());
    const declared = klipy.manifest.contributes.mediaSource.find(source => source.kinds.includes('gif'));
    if (!declared) throw new Error('Missing bundled GIF source');
    // Substitute the RPC transport, retaining the actual picker dispatch payload and installed handler.
    let dispatchedResult: ReturnType<typeof kit.invokeAction> | undefined;
    fixture.execute.mockImplementation(async (_machineId, request) => {
        dispatchedResult = kit.invokeAction(request.qualifiedActionId.endsWith('/acquire')
            ? declared.acquire : declared.search, request.input,
            { surface: 'ui', accountScope: lifetime.scope });
        return { supported: true, result: { ok: true, result: await dispatchedResult } };
    });
    const [source] = resolvePluginMediaSources({ ...fixture.context, accountLifetime: lifetime,
        kind: 'gif', readKlipyConfigured: () => true });
    if (!source) throw new Error('Expected the configured GIF source');
    const onPick = vi.fn();
    const alwaysLoad = vi.fn();
    const screen = await renderScreen(<ExpressionPickerView recentsScope={lifetime.scope}
        mode="compose" initialTab="gifs" gifSource={source} askBeforeLoadingExternalGifs
        onPick={onPick} onClose={() => {}} onAlwaysLoadGifs={alwaysLoad} onManagePacks={() => {}} />);
    await flushHookEffects();
    expect(vendor).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync('expression-picker-gif-load-once');
    // Observe the real RPC/handler completion, not a fixed number of microtask turns.
    await act(async () => {
        const result = await vi.waitFor(() => {
            if (!dispatchedResult) throw new Error('Picker search has not reached the RPC boundary');
            return dispatchedResult;
        });
        expect(result).toMatchObject({ kind: 'results', items: [{ itemRef: 'hello' }] });
    });
    await flushHookEffects();
    expect(screen.findByTestId('expression-gif-hello')).not.toBeNull();
    await screen.pressByTestIdAsync('expression-gif-hello');
    await flushHookEffects();
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ kind: 'linked_gif', vendorId: 'hello' }), 'send');
    expect(alwaysLoad).not.toHaveBeenCalled();
    const state = getStorage().getState();
    expect(readAccountSettingsForScope({ scope: lifetime.scope, focusedScope: state.settingsScope,
        focusedSettings: state.settings }).askBeforeLoadingExternalGifs).toBe(true);
    expect(vendor).toHaveBeenCalledTimes(1);
});
