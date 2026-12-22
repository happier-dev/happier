import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

const routes = createExpoRouterMock();
vi.mock('expo-router', () => routes.module);
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// The device's certificate store below is what makes this a device that can hold one; the rest of the platform
// (credential storage included) is the harness's web one.
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const runtime = await createReactNativeWebMock({ Platform: { OS: 'web' } });
    return { ...runtime, Platform: { ...runtime.Platform, get OS() { return device.readsAndroidPolicy ? 'android' : 'web'; } } };
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
const modal = vi.hoisted(() => ({ confirm: null as null | ((...args: unknown[]) => Promise<boolean>) }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    const mock = createModalModuleMock({ confirmResult: true });
    modal.confirm = mock.module.Modal.confirm as never;
    return mock.module;
});

// The device's certificate store (iOS keychain / Android KeyChain) is the boundary: what it keeps for an origin, and
// removing it. Everything above it (selection, the saved-change owner, the page) runs for real.
const device = vi.hoisted(() => ({
    bindings: new Map<string, unknown>(),
    managedPolicy: null as string | null,
    readsAndroidPolicy: false,
    removed: [] as string[],
    listeners: new Set<(event: { origin: string }) => void>(),
}));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    HomeClientCertificatePasswordInput: null,
    homeClientCertificateNative: {
        async readBinding(origin: string) { return device.bindings.get(origin) ?? null; },
        async readManagedOrganizationPolicy() { return device.managedPolicy; },
        async readManagedBinding() { return { status: 'failed', code: 'client_certificate_unavailable' }; },
        async choose() { return { status: 'cancelled' }; },
        async cancel() {},
        async removeBinding(origin: string) {
            device.removed.push(origin);
            device.bindings.delete(origin);
            // Like the iOS and Android modules, a committed removal publishes `bindingChanged` for the origin.
            for (const listener of device.listeners) listener({ origin });
            return { status: 'removed', previousBindingId: null };
        },
        async prepareBinding() { return { status: 'unbound' }; },
        async startEndpoint() { return { handle: 'fixture', capability: 'local-only', port: 49152 }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
        addListener(event: string, listener: (event: { origin: string }) => void) {
            if (event !== 'bindingChanged') return { remove() {} };
            device.listeners.add(listener);
            return { remove() { device.listeners.delete(listener); } };
        },
    },
}));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { HomeSettingsPage } = await import('./HomeSettingsPage');
const { HomesCollectionProvider } = await import('./HomesCollection');
const { t } = await import('@/text');

const ORIGIN = 'https://harbor.example.test:8443';
const CERTIFICATE = 'settings.homes.home.certificate';
const CARD = `${CERTIFICATE}.card`;

beforeEach(async () => {
    await home.reset();
    routes.resetParams();
    device.bindings.clear();
    device.removed.length = 0;
    device.managedPolicy = null;
    await home.addHome({ name: 'Harbor', serverUrl: ORIGIN, accountId: null, active: true });
});

afterEach(async () => {
    standardCleanup();
    await home.reset();
});

async function renderHome() {
    const { listServerProfiles } = await import('@/sync/domains/server/serverProfiles');
    const profile = listServerProfiles().find((candidate) => candidate.serverUrl === ORIGIN);
    return renderScreen(<AuthProvider initialCredentials={null}>
        <HomesCollectionProvider><HomeSettingsPage homeId={profile?.id ?? ''} /></HomesCollectionProvider>
    </AuthProvider>);
}

function cardAction(screen: Awaited<ReturnType<typeof renderHome>>, id: string) {
    return screen.findAll((node) => Array.isArray(node.props?.actions) && node.props?.overflowTriggerTestID === `${CARD}.options`)
        .flatMap((node) => node.props.actions as Array<{ id: string; onPress: () => void }>)
        .find((action) => action.id === id);
}

describe('A saved Home’s certificate on this device', () => {
    it('shows the certificate this device keeps for the Home, for its exact address, and removes it only after asking', async () => {
        device.bindings.set(ORIGIN, {
            label: 'Maya Chen', issuer: 'Harbor CA', expiresAt: null, status: 'available', managed: false, locked: false,
        });
        const screen = await renderHome();

        await vi.waitFor(() => expect(screen.findByTestId(CARD)).not.toBeNull());
        expect(screen.getTextContent()).toContain('Maya Chen');
        expect(screen.getTextContent()).toContain(t('homesJourneys.certificate.forAddress', { address: 'harbor.example.test:8443' }));
        expect(cardAction(screen, 'replace')).toBeTruthy();

        // The press only starts Remove (confirm, then the saved change), so it is not awaited inside act.
        act(() => { cardAction(screen, 'remove')?.onPress(); });
        await vi.waitFor(() => expect(modal.confirm).toHaveBeenCalledTimes(1));
        await vi.waitFor(() => expect(device.removed).toEqual([ORIGIN]), { timeout: 15_000 });
        await vi.waitFor(() => expect(screen.findByTestId(CARD)).toBeNull());
    });

    it('keeps the certificate when the person does not confirm Remove', async () => {
        device.bindings.set(ORIGIN, {
            label: 'Maya Chen', issuer: null, expiresAt: null, status: 'available', managed: false, locked: false,
        });
        vi.mocked(modal.confirm!).mockResolvedValueOnce(false);
        const screen = await renderHome();
        await vi.waitFor(() => expect(screen.findByTestId(CARD)).not.toBeNull());

        await act(async () => { cardAction(screen, 'remove')?.onPress(); });
        expect(modal.confirm).toHaveBeenCalled();
        expect(device.removed).toEqual([]);
        expect(screen.findByTestId(CARD)).not.toBeNull();
    });

    it('shows current Homes sharing the exact certificate origin when opening its details', async () => {
        device.bindings.set(ORIGIN, {
            label: 'Maya Chen', issuer: 'Harbor CA', expiresAt: null, status: 'available', managed: false, locked: false,
        });
        const screen = await renderHome();
        await vi.waitFor(() => expect(screen.findByTestId(CARD)).not.toBeNull());

        const { adoptHomeProfile, upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
        const canonicalServerUrl = 'https://workshop.example.test';
        const serverIdentityId = 'srv_workshop_home';
        await act(async () => {
            await adoptHomeProfile({
                descriptor: { serverUrl: canonicalServerUrl, canonicalServerUrl, homeServerIdentityId: serverIdentityId },
                addressSelection: { enteredUrl: `${ORIGIN}/workshop`, canonicalServerUrl, serverIdentityId, useCanonical: false },
                suggestedName: 'Workshop Home',
                source: 'manual',
            });
            await upsertServerProfile({ serverUrl: 'https://harbor.example.test/other', name: 'Other port', source: 'manual' });
        });

        expect(screen.getTextContent()).not.toContain('Workshop Home');
        expect(screen.findByTestId(`${CERTIFICATE}.details.header`)).not.toBeNull();
        await act(async () => { screen.pressByTestId(`${CERTIFICATE}.details.header`); });
        const details = screen.getTextContent();
        expect(details).toContain('Harbor CA');
        expect(details).toContain('Workshop Home');
        expect(details).toContain(`${ORIGIN}/workshop`);
        expect(details).not.toContain('Other port');
    });

    it('shows nothing for a Home this device keeps no certificate for', async () => {
        const screen = await renderHome();
        await vi.waitFor(() => expect(screen.findByTestId('settings.homes.home.header')).not.toBeNull());
        expect(screen.findByTestId(CARD)).toBeNull();
    });

    it('shows IT recovery and withholds personal certificate actions when a locked grant is absent', async () => {
        device.managedPolicy = JSON.stringify({
            schemaVersion: 4,
            organization: 'Harbor',
            home: { url: ORIGIN, locked: true, clientCertificate: { reference: 'harbor-managed', locked: true } },
        });
        device.bindings.set(ORIGIN, {
            label: 'Personal certificate', issuer: null, expiresAt: null, status: 'available', managed: false, locked: false,
        });
        const { initializeMobileOrganizationPolicy } = await import('@/sync/domains/organizationPolicy/organizationPolicy');
        // Observe native configuration as startup does while retaining the mounted harness's storage boundary.
        device.readsAndroidPolicy = true;
        try {
            await initializeMobileOrganizationPolicy?.();
        } finally {
            device.readsAndroidPolicy = false;
        }
        const screen = await renderHome();

        expect(screen.findByTestId(CARD)).toBeNull();
        expect(screen.findByTestId('settings.homes.home.certificate.failure')).not.toBeNull();
        expect(screen.getTextContent()).toContain('homesJourneys.certificate.managedUnavailableBody');
        expect(screen.findByTestId('settings.homes.home.certificate.choose-another')).toBeNull();
    });
});
