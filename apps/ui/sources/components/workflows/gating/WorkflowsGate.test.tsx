import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred, createRootLayoutFeaturesResponse, renderScreen, standardCleanup } from '@/dev/testkit';
import {
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { createAccountSettingsHttpBoundary } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const { routerPush, route } = vi.hoisted(() => ({
    routerPush: vi.fn(),
    route: { params: {} as Record<string, string> },
}));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ params: () => route.params, router: { push: routerPush } }).module;
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

installDisconnectedServerSocketBoundary();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
beforeAll(loadSyncSingletonForTests);
const { WorkflowsGate } = await import('./WorkflowsGate');

let serverId: string;
beforeEach(async () => {
    await homes.reset();
    installHomeGovernanceBoundaries(homes);
    const { getStorage } = await import('@/sync/domains/state/storage');
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    getStorage().setState({ settings: { ...settingsDefaults, experiments: false }, settingsScope: null });
    const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
    resetServerFeaturesClientForTests();
    serverId = await homes.addHome({ name: 'Workflow Home', serverUrl: 'https://workflow-gate.example', accountId: 'gate-account' });
});

afterEach(() => {
    standardCleanup();
    route.params = {};
    routerPush.mockReset();
    vi.restoreAllMocks();
});

/** A signed-in App reads its Home's features from the signed-in endpoint. */
function answerFeatures(home: string, answer: Parameters<typeof homes.answer>[2]) {
    homes.answer(home, '/v1/features', answer);
    homes.answer(home, '/v1/features/authenticated', answer);
}

async function publishFeatures(workflows: boolean, automations = true) {
    const features = createRootLayoutFeaturesResponse({ features: {
        workflows: { enabled: workflows }, automations: { enabled: automations },
    } });
    answerFeatures(serverId, { body: features });
    const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    return getServerFeaturesSnapshot({ serverId, force: true });
}

async function renderGate(surface?: 'destination') {
    return (await renderScreen(
        <WorkflowsGate {...(surface ? { surface } : {})}><Allowed /></WorkflowsGate>,
    )).tree;
}

describe('WorkflowsGate', () => {
    it.each(['workflow', 'destination'] as const)('keeps the %s surface gated when the Home turns Workflows off', async (surface) => {
        await publishFeatures(false, true);
        const screen = await renderScreen(<WorkflowsGate surface={surface}><Allowed /></WorkflowsGate>);
        expect(screen.findAllByProps({ testID: 'workflows-allowed-child' })).toHaveLength(0);
        expect(screen.tree.root.findByProps({ testID: 'workflows-gate-disabled' }).props).toMatchObject({
            title: 'workflows.destination.gate.serverTitle',
            reason: 'workflows.destination.gate.serverBody',
        });
    });
    it('fails closed while the decisions are unresolved', async () => {
        const response = createDeferred<void>();
        answerFeatures(serverId, { body: createRootLayoutFeaturesResponse(), respondAfter: response.promise });
        try {
            const tree = await renderGate();
            expect(tree.root.findAllByProps({ testID: 'workflows-allowed-child' })).toHaveLength(0);
            expect(tree.root.findByProps({ testID: 'workflows-gate-loading' }).props).toMatchObject({
                kind: 'loading',
                accessibilitySemantics: 'status',
            });
        } finally {
            await act(async () => { response.resolve(); await response.promise; });
        }
    });

    it('renders children only for the enabled Workflows decision', async () => {
        await publishFeatures(true);
        const tree = await renderGate();

        expect(tree.root.findAllByProps({ testID: 'workflows-allowed-child' })).toHaveLength(1);
    });

    /**
     * Showing last-known data while refreshing: a decision that re-resolves (its snapshot reloading
     * under a slow or briefly offline server) must not unmount an open editor or Run, which would
     * drop its document, pane and tab for a full-page loading state.
     */
    it('keeps an admitted destination mounted while its decision re-resolves', async () => {
        await publishFeatures(true);
        const tree = await renderGate();
        const child = tree.root.findByProps({ testID: 'workflows-allowed-child' });

        const { deleteServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        await act(async () => { deleteServerFeaturesSnapshot({ serverId }); });

        expect(tree.root.findAllByProps({ testID: 'workflows-gate-loading' })).toHaveLength(0);
        // The same mounted child, not a remount.
        expect(tree.root.findByProps({ testID: 'workflows-allowed-child' })).toBe(child);
    });

    it('does not carry an admitted destination into a different unresolved Home', async () => {
        await publishFeatures(true);
        const tree = await renderGate();
        expect(tree.root.findAllByProps({ testID: 'workflows-allowed-child' })).toHaveLength(1);
        const response = createDeferred<void>();
        let nextServerId = '';
        await act(async () => {
            nextServerId = await homes.addHome({
                name: 'Unresolved Home', serverUrl: 'https://workflow-gate-next.example',
                accountId: 'next-account', active: false,
            });
            answerFeatures(nextServerId, {
                body: createRootLayoutFeaturesResponse(), respondAfter: response.promise,
            });
        });
        try {
            const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
            await act(async () => { await setActiveServerId(nextServerId, { scope: 'device' }); });
            expect(tree.root.findAllByProps({ testID: 'workflows-allowed-child' })).toHaveLength(0);
            expect(tree.root.findByProps({ testID: 'workflows-gate-loading' }).props.kind).toBe('loading');
        } finally {
            await act(async () => { response.resolve(); await response.promise; });
        }
    });

    /**
     * An unavailable capability is not a failed read: the canonical Workflow problem mapping owns the
     * copy and its (absent) repair, so no retry is offered that could never succeed.
     */
    it.each(['missing bit', 'malformed bit', 'no feature answer'] as const)('states Workflows are unavailable with %s, with no repair', async (scenario) => {
        const features = createRootLayoutFeaturesResponse();
        const { workflows: _workflows, ...otherFeatures } = features.features;
        if (scenario === 'no feature answer') {
            answerFeatures(serverId, { status: 500, body: {} });
        } else {
            answerFeatures(serverId, { body: { ...features, features: {
                ...otherFeatures, ...(scenario === 'malformed bit' ? { workflows: { enabled: 'false' } } : {}),
            } } });
        }
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        await getServerFeaturesSnapshot({ serverId, force: true });
        const tree = await renderGate();

        expect(tree.root.findAllByProps({ testID: 'workflows-allowed-child' })).toHaveLength(0);
        const unavailable = tree.root.findByProps({ testID: 'workflows-gate-disabled' });
        expect(unavailable.props).toMatchObject({
            kind: 'unavailable',
            title: 'workflows.unavailable.title',
            reason: 'workflows.unavailable.body',
        });
        expect(unavailable.props.action).toBeUndefined();
        // The refusal is the whole page, so it draws the failed scene rather than the offline cloud (SWEEP-B).
        expect(tree.root.findAll((node) => typeof node.type === 'string' && node.props.testID === 'scene-planet').length).toBeGreaterThan(0);
    });

    it('leads a local disablement to the Workflows switch that repairs it', async () => {
        await publishFeatures(true);
        const { getStorage } = await import('@/sync/domains/state/storage');
        getStorage().setState(state => ({ settings: { ...state.settings, featureToggles: { automations: false } } }));
        const tree = await renderGate();

        expect(tree.root.findAllByProps({ testID: 'workflows-allowed-child' })).toHaveLength(0);
        const local = tree.root.findByProps({ testID: 'workflows-gate-local' });
        expect(local.props).toMatchObject({
            title: 'workflows.destination.gate.dependencyTitle',
            reason: 'workflows.destination.gate.dependencyBody',
        });
        local.props.action.onPress();
        expect(routerPush).toHaveBeenCalledWith(`/settings/features?serverId=${encodeURIComponent(serverId)}&setting=features.workflows`);
    });

    it('recovers the addressed Workflows switch with All Homes selected', async () => {
        const serverUrl = 'https://workflow-gate.example';
        const accountId = 'gate-account';
        const otherUrl = 'https://workflows-unavailable.example';
        await publishFeatures(true);
        const other = await homes.addHome({
            name: 'Unavailable Home', serverUrl: otherUrl,
            accountId: 'other-account', active: false,
        });
        answerFeatures(other, { body: createRootLayoutFeaturesResponse({ features: {
            workflows: { enabled: false }, automations: { enabled: false },
        } }) });
        const settingsHttp = createAccountSettingsHttpBoundary({ serverUrl, initialAccounts: [{
            accountId, snapshot: { version: 1, content: { t: 'plain', v: {
                featureToggles: { automations: false },
                actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
            } } },
        }] });
        homes.answer(serverId, '/v1/account/encryption/currentness', {
            body: (await import('@/dev/testkit/fixtures/accountEncryptionCurrentness')).createPlainAccountEncryptionCurrentnessFixture(),
        });
        const { profileDefaults } = await import('@/sync/domains/profiles/profile');
        homes.answer(serverId, '/v1/account/profile', { body: { ...profileDefaults, id: accountId } });
        const connection = await restoreServerAccountForTest({
            serverUrl, accountId, additionalRequestOrigins: [otherUrl],
            request: async (url, init) => settingsHttp.handle(url, init) ?? await homes.request(url, init),
        });
        try {
            const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
            await getServerFeaturesSnapshot({ serverId, force: true });
            await getServerFeaturesSnapshot({ serverId: other, force: true });
            const { selectAllHomes } = await import('@/sync/domains/server/selection/homeViewSelectionState');
            const { getActiveServerId } = await import('@/sync/domains/server/serverProfiles');
            const { getStorage } = await import('@/sync/domains/state/storage');
            await selectAllHomes({ scope: 'device' });
            await vi.waitFor(() => expect(getStorage().getState().settings.featureToggles.automations).toBe(false));
            route.params = { serverId };
            const tree = await renderGate('destination');
            tree.root.findByProps({ testID: 'workflows-gate-local' }).props.action.onPress();
            await act(async () => tree.unmount());

            const href = routerPush.mock.calls[0]?.[0];
            expect(typeof href).toBe('string');
            route.params = Object.fromEntries(new URL(href, 'https://app.example').searchParams);
            const { WorkspaceRouteBody } = await import('@/app/(app)/settings/features');
            const settings = await renderScreen(<WorkspaceRouteBody />);
            const toggle = settings.findAllByTestId('settings-feature-toggle-workflows')
                .find(node => typeof node.props.onValueChange === 'function');
            expect(toggle?.props.value).toBe(false);
            expect(toggle?.props.disabled).toBe(false);
            await act(async () => toggle!.props.onValueChange(true));
            await vi.waitFor(() => expect(getStorage().getState().settings.featureToggles.automations).toBe(true));
            await settings.unmount();

            route.params = { serverId };
            const reopened = await renderGate('destination');
            expect(reopened.root.findByProps({ testID: 'workflows-allowed-child' })).toBeDefined();
            await act(async () => reopened.unmount());
            route.params = { serverId: other };
            const unavailable = await renderGate('destination');
            expect(unavailable.root.findByProps({ testID: 'workflows-gate-disabled' }).props.action).toBeUndefined();
            await act(async () => unavailable.unmount());
            expect(getActiveServerId()).toBe(serverId);
        } finally {
            await connection.dispose();
        }
    });

    it('offers the destination repair on the home that also governs triggers', async () => {
        await publishFeatures(true);
        const { getStorage } = await import('@/sync/domains/state/storage');
        getStorage().setState(state => ({ settings: { ...state.settings, featureToggles: { automations: false } } }));
        const tree = await renderGate('destination');

        expect(tree.root.findByProps({ testID: 'workflows-gate-local' }).props).toMatchObject({
            title: 'workflows.destination.gate.localTitle',
            reason: 'workflows.destination.gate.localBody',
        });
    });
});

function Allowed(): React.ReactElement {
    return React.createElement('Text', { testID: 'workflows-allowed-child' }, 'Allowed');
}
