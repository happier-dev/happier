import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { readGlassVariablesAt, resolveGlassPaint } from '@/dev/testkit/glass/resolveGlassPaint';
import { createDeferred, flattenTestStyle, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { storage } from '@/sync/domains/state/storageStore';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { installAutomationComponentCommonModuleMocks } from '../automationComponentTestHelpers';
import { AutomationsGate } from './AutomationsGate';

const routerPush = vi.hoisted(() => vi.fn());
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module);
installDisconnectedServerSocketBoundary();
installAutomationComponentCommonModuleMocks();

let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
let previousState = storage.getState();
let featureResponse = createRootLayoutFeaturesResponse();
let pendingFeatures: ReturnType<typeof createDeferred<Response>> | null = null;
const featureRequests: string[] = [];
function primeReady() {
    primeServerFeaturesSnapshot({ serverId: connection.home.id, snapshot: { status: 'ready', features: featureResponse } });
}
beforeEach(async () => {
    previousState = storage.getState();
    await home.reset();
    resetServerFeaturesClientForTests();
    featureRequests.length = 0;
    pendingFeatures = null;
    featureResponse = createRootLayoutFeaturesResponse();
    await loadSyncSingletonForTests();
    const serverId = await home.addHome({ name: 'Automations gate', serverUrl: 'https://automations-gate.test', accountId: 'gate-account' });
    home.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {} }, version: 1 } });
    connection = await restoreServerAccountForTest({ serverUrl: 'https://automations-gate.test', accountId: 'gate-account',
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') {
                featureRequests.push(path);
                return pendingFeatures?.promise ?? Response.json(featureResponse);
            }
            return home.request(url, init);
        } });
    await waitForHomeGovernance(() => {
        const scope = { serverId: connection.serverId, accountId: 'gate-account' };
        expect(storage.getState().profileScope).toEqual(scope);
        expect(storage.getState().settingsScope).toEqual(scope);
        expect(storage.getState().settingsVersion).toBe(1);
    });
    storage.getState().applySettingsLocal({ experiments: true,
        featureToggles: { ...storage.getState().settings.featureToggles, automations: true } });
    primeReady();
});
afterEach(async () => {
    standardCleanup();
    pendingFeatures?.resolve(Response.json(featureResponse));
    await connection.dispose();
    await home.reset();
    resetServerFeaturesClientForTests();
    storage.setState(previousState);
    routerPush.mockClear();
});
function allowed() { return <AutomationsGate><TextStub>Allowed</TextStub></AutomationsGate>; }
function TextStub(props: { children: string }) {
    return React.createElement('Text', { ...props, testID: 'automations-allowed-child' });
}

describe('AutomationsGate', () => {
    it('follows the active Home’s capabilities in All Homes', async () => {
        const { selectAllHomes } = await import('@/sync/domains/server/selection/homeViewSelectionState');
        const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
        const other = await home.addHome({ name: 'Other Home', serverUrl: 'https://other-automations-gate.test',
            accountId: 'other-account', active: false });
        const disabled = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: false } } });
        home.answer(other, '/v1/features', { body: disabled });
        home.answer(other, '/v1/features/authenticated', { body: disabled });
        primeServerFeaturesSnapshot({ serverId: other, snapshot: { status: 'ready', features: disabled } });
        await selectAllHomes({ scope: 'device' });
        const screen = await renderScreen(allowed());
        await vi.waitFor(() => expect(screen.findByTestId('automations-allowed-child')).not.toBeNull());
        await React.act(async () => { await setActiveServerId(other, { scope: 'device' }); });
        await vi.waitFor(() => expect(screen.findByTestId('automations-gate-disabled')).not.toBeNull());
    });

    it('renders a loading state while automations support is unresolved', async () => {
        pendingFeatures = createDeferred<Response>();
        resetServerFeaturesClientForTests();
        const { GlassSurface } = await import('@/components/ui/glass/GlassSurface');
        const { GlassRuntimeEnvironmentProvider } = await import('@/components/ui/glass/glassRuntimeEnvironment');
        const { GlassMaterialSettingsProvider } = await import('@/components/ui/glass/useGlassMaterialSettings');
        const { glassPresetMaterials } = await import('@/components/ui/glass/glassMaterial');
        const { resolveGlassPresentationVariables } = await import('@/components/ui/glass/glassDocumentPresentation');
        const screen = await renderScreen(<GlassMaterialSettingsProvider value={{ glassSurfaceMaterials: glassPresetMaterials('everywhere') }}>
            <GlassRuntimeEnvironmentProvider value={{ atmosphereBehind: 'wallpaper' }}>
                <GlassSurface plane surfaceGroup="content" atmosphereCoat="reading">{allowed()}</GlassSurface>
            </GlassRuntimeEnvironmentProvider>
        </GlassMaterialSettingsProvider>);
        const spinner = screen.findAllByProps({ accessibilityRole: 'progressbar' }).find(node => typeof node.type === 'string');
        let container = spinner?.parent;
        while (container && typeof container.type !== 'string') container = container.parent;
        // The page behind shows through: read what the browser paints, not the variable it is bound to.
        const variables = readGlassVariablesAt(container!, resolveGlassPresentationVariables(
            { glassSurfaceMaterials: glassPresetMaterials('everywhere') }, { atmosphereBehind: 'wallpaper' }));
        expect(resolveGlassPaint(String(flattenTestStyle(container?.props.style).backgroundColor), variables)).toBe('transparent');
        expect(screen.findByTestId('automations-allowed-child')).toBeNull();
        expect(screen.findAllByProps({ accessibilityRole: 'progressbar' }).length).toBeGreaterThan(0);
        pendingFeatures.resolve(Response.json(featureResponse));
        await vi.waitFor(() => expect(screen.findByTestId('automations-allowed-child')).not.toBeNull());
    });
    it('renders children when automations are enabled', async () => {
        const screen = await renderScreen(allowed());
        expect(screen.findByTestId('automations-allowed-child')).not.toBeNull();
        expect(screen.findAllByProps({ accessibilityRole: 'progressbar' })).toHaveLength(0);
        expect(screen.findByTestId('automations-gate-disabled')).toBeNull();
    });
    it('renders a disabled state when automations are unavailable', async () => {
        featureResponse = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: false }, automations: { enabled: true } } });
        primeReady();
        const screen = await renderScreen(allowed());
        expect(screen.findByTestId('automations-allowed-child')).toBeNull();
        expect(screen.findByTestId('automations-gate-disabled')).not.toBeNull();
        expect(screen.findAllByProps({ accessibilityRole: 'progressbar' })).toHaveLength(0);
    });
});
describe('AutomationsGate next action', () => {
    it.each([true, false])('links a setting-blocked state to the Features toggle that turns it on (experiments %s)', async (experiments) => {
        storage.getState().applySettingsLocal({ experiments,
            featureToggles: { ...storage.getState().settings.featureToggles, automations: false } });
        const screen = await renderScreen(allowed());
        await screen.pressByTestIdAsync('automations-gate-disabled-action');
        expect(routerPush).toHaveBeenCalledWith('/settings/features?setting=features.workflows');
    });
    it('says the Home turned automations off, and offers no link, when the server blocks them', async () => {
        featureResponse = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: false }, automations: { enabled: true } } });
        primeReady();
        const screen = await renderScreen(allowed());
        expect(screen.findByTestId('automations-gate-disabled-action')).toBeNull();
        expect(screen.findByTestId('automations-gate-disabled-title')?.props.children).toBe('automationPages.gate.serverTitle');
        expect(screen.findByTestId('automations-gate-disabled-reason')?.props.children).toBe('automationPages.gate.serverBody');
    });
});
describe('AutomationsGate availability truth', () => {
    it('does not claim administrators turned automations off when the Home could not be checked, and retries the probe', async () => {
        primeServerFeaturesSnapshot({ serverId: connection.home.id, snapshot: { status: 'error', reason: 'network' } });
        const screen = await renderScreen(allowed());
        expect(screen.findByTestId('automations-gate-unknown-title')?.props.children).toBe('automationPages.gate.unknownTitle');
        expect(screen.findAllByProps({ title: 'automationPages.gate.serverTitle' })).toHaveLength(0);
        const readsBeforeRetry = featureRequests.length;
        await screen.pressByTestIdAsync('automations-gate-unknown-action');
        expect(featureRequests.length).toBeGreaterThan(readsBeforeRetry);
        await vi.waitFor(() => expect(screen.findByTestId('automations-allowed-child')).not.toBeNull());
    });
    it('says the Home does not support automations yet when its server predates them', async () => {
        primeServerFeaturesSnapshot({ serverId: connection.home.id, snapshot: { status: 'unsupported', reason: 'endpoint_missing' } });
        const screen = await renderScreen(allowed());
        expect(screen.findByTestId('automations-gate-unsupported-title')?.props.children).toBe('automationPages.gate.unsupportedTitle');
        expect(screen.findByTestId('automations-gate-unsupported-reason')?.props.children).toBe('automationPages.gate.unsupportedBody');
        expect(screen.findByTestId('automations-gate-unsupported-action')).toBeNull();
        expect(screen.findAllByProps({ title: 'automationPages.gate.serverTitle' })).toHaveLength(0);
    });
});
