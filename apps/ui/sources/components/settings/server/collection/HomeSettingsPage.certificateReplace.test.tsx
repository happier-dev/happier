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
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);

// The device's certificate store (iOS keychain / Android KeyChain) is the boundary: the saved certificate, the person's
// choice in the system picker, and preparing the chosen one, which stays open while the Home checks it. Everything above
// it (the saved selection, the saved-change owner, the page and the collection) runs for real.
const device = vi.hoisted(() => ({
    bindings: new Map<string, unknown>(),
    cancelled: [] as string[],
    rejectTrial: false,
}));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    HomeClientCertificatePasswordInput: null,
    homeClientCertificateNative: {
        async readBinding(origin: string) { return device.bindings.get(origin) ?? null; },
        async readManagedOrganizationPolicy() { return null; },
        async readManagedBinding() { return { status: 'failed', code: 'client_certificate_unavailable' }; },
        async choose() {
            return { status: 'selected', binding: {
                label: 'New certificate', issuer: null, expiresAt: null, status: 'available', managed: false, locked: false,
            } };
        },
        async cancel(_origin: string, attempt: string) { device.cancelled.push(attempt); },
        async removeBinding() { return { status: 'removed', previousBindingId: null }; },
        prepareBinding(_origin: string, attempt: string | null) {
            if (attempt && device.rejectTrial) {
                return Promise.resolve({ status: 'failed', code: 'client_certificate_rejected' } as const);
            }
            // Keep verification pending for the tests that leave or cancel it.
            return new Promise(() => {});
        },
        async startEndpoint() { return { handle: 'fixture', capability: 'local-only', port: 49152 }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
        addListener() { return { remove() {} }; },
    },
}));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { HomeSettingsPage } = await import('./HomeSettingsPage');
const { HomesCollectionList, HomesCollectionProvider } = await import('./HomesCollection');

const ORIGIN = 'https://harbor.example.test:8443';
const CERTIFICATE = 'settings.homes.home.certificate';
const CARD = `${CERTIFICATE}.card`;
const ATTENTION = 'settings.homes.home.attention';

beforeEach(async () => {
    await home.reset();
    device.bindings.clear();
    device.cancelled.length = 0;
    device.rejectTrial = false;
    await home.addHome({ name: 'Harbor', serverUrl: ORIGIN, accountId: null, active: true });
});

afterEach(async () => {
    standardCleanup();
    await home.reset();
});

describe('Replacing a saved Home’s certificate on this device', () => {
    it('keeps the banner’s trial on Back and lets the saved card cancel it on return', async () => {
        device.bindings.set(ORIGIN, {
            label: 'Original certificate', issuer: null, expiresAt: null, status: 'expired', managed: false, locked: false,
        });
        const { storage } = await import('@/sync/domains/state/storage');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const target = getActiveServerSnapshot();
        publishAppliedActiveServerSnapshot(target, false);
        const content = (open: boolean) => <AuthProvider initialCredentials={null}>
            <HomesCollectionProvider>
                <HomesCollectionList variant="rail" />
                {open && <HomeSettingsPage homeId={target.serverId} />}
            </HomesCollectionProvider>
        </AuthProvider>;
        const screen = await renderScreen(content(true));
        try {
            act(() => storage.getState().setHomeAdmission({ target, verdict: {
                kind: 'refused', code: 'client_certificate_expired', retryable: false,
            } }));
            await vi.waitFor(() => expect(screen.findByTestId('settings.homes.home.attention.action')).not.toBeNull());
            await screen.pressByTestIdAsync('settings.homes.home.attention.action');
            await vi.waitFor(() => expect(screen.findByTestId(`${CARD}.cancel`)).not.toBeNull());
            await screen.update(content(false));
            expect(screen.getTextContent()).toContain('homesJourneys.certificate.checking');
            expect(device.cancelled).toEqual([]);

            await screen.update(content(true));
            expect(screen.getTextContent()).toContain('New certificate');
            await screen.pressByTestIdAsync(`${CARD}.cancel`);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Original certificate'));
            expect(screen.getTextContent()).not.toContain('New certificate');
            expect(device.cancelled).toHaveLength(1);
        } finally {
            act(() => storage.getState().setHomeAdmission(null));
            await screen.unmount();
        }
    });

    it.each([
        { state: 'already healthy', wasRefused: false },
        { state: 'healthy again', wasRefused: true },
    ])('keeps a failed trial on the card when the saved Home is $state', async ({ wasRefused }) => {
        device.bindings.set(ORIGIN, {
            label: 'Original certificate', issuer: null, expiresAt: null, status: 'available', managed: false, locked: false,
        });
        device.rejectTrial = true;
        const { storage } = await import('@/sync/domains/state/storage');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const target = getActiveServerSnapshot();
        const showHealthyHome = () => storage.setState({
            endpointStatus: 'online', endpointReason: null, socketStatus: 'connected',
        });
        publishAppliedActiveServerSnapshot(target);
        showHealthyHome();
        const screen = await renderScreen(<AuthProvider initialCredentials={null}>
            <HomesCollectionProvider><HomeSettingsPage homeId={target.serverId} /></HomesCollectionProvider>
        </AuthProvider>);
        try {
            await vi.waitFor(() => expect(screen.findByTestId(CARD)).not.toBeNull());
            expect(screen.findByTestId(ATTENTION)).toBeNull();
            if (wasRefused) {
                act(() => storage.setState({ endpointStatus: 'offline', endpointReason: 'client_certificate_expired' }));
                await vi.waitFor(() => expect(screen.getTextContent(screen.findByTestId(ATTENTION)!))
                    .toContain('homesJourneys.certificate.expiredTitle'));
                await screen.pressByTestIdAsync(`${ATTENTION}.action`);
            } else {
                const replace = screen.findAll((node) => Array.isArray(node.props?.actions) && node.props?.overflowTriggerTestID === `${CARD}.options`)
                    .flatMap((node) => node.props.actions as Array<{ id: string; onPress: () => void }>)
                    .find((action) => action.id === 'replace');
                expect(replace).toBeDefined();
                act(() => { replace?.onPress(); });
            }
            await vi.waitFor(() => expect(screen.findByTestId(`${CERTIFICATE}.failure`)).not.toBeNull());
            if (wasRefused) {
                expect(screen.getTextContent(screen.findByTestId(ATTENTION)!)).toContain('homesJourneys.certificate.rejectedTitle');
                act(showHealthyHome);
            }
            expect(screen.findByTestId(ATTENTION)).toBeNull();
            expect(screen.findByTestId(`${CERTIFICATE}.failure`)).not.toBeNull();
            expect(screen.getTextContent()).toContain('Original certificate');
        } finally {
            await screen.unmount();
            storage.getState().resetEndpointConnectivity();
            storage.getState().setSocketStatus('disconnected');
            publishAppliedActiveServerSnapshot(target, false);
        }
    });

    it('says Checking on the detail and the Home’s collection row, and Cancel keeps the saved certificate', async () => {
        device.bindings.set(ORIGIN, {
            label: 'Maya Chen', issuer: 'Harbor CA', expiresAt: null, status: 'available', managed: false, locked: false,
        });
        const { listServerProfiles } = await import('@/sync/domains/server/serverProfiles');
        const profile = listServerProfiles().find((candidate) => candidate.serverUrl === ORIGIN);
        const screen = await renderScreen(<AuthProvider initialCredentials={null}>
            <HomesCollectionProvider>
                <HomesCollectionList variant="rail" />
                <HomeSettingsPage homeId={profile?.id ?? ''} />
            </HomesCollectionProvider>
        </AuthProvider>);
        await vi.waitFor(() => expect(screen.findByTestId(CARD)).not.toBeNull());
        const rowSubtitle = () => screen.findAll((node) => typeof node.props?.testID === 'string'
            && node.props.testID.startsWith('settings.homes.row.') && typeof node.props.subtitle === 'string')[0]?.props.subtitle as string | undefined;
        expect(rowSubtitle()).not.toContain('homesJourneys.certificate.checking');

        const replace = screen.findAll((node) => Array.isArray(node.props?.actions) && node.props?.overflowTriggerTestID === `${CARD}.options`)
            .flatMap((node) => node.props.actions as Array<{ id: string; onPress: () => void }>)
            .find((action) => action.id === 'replace');
        act(() => { replace?.onPress(); });

        await vi.waitFor(() => expect(screen.findByTestId(`${CARD}.cancel`)).not.toBeNull());
        expect(screen.getTextContent()).toContain('New certificate');
        expect(screen.getTextContent()).toContain('homesJourneys.certificate.checking');
        expect(rowSubtitle()).toContain('homesJourneys.certificate.checking');

        await screen.pressByTestIdAsync(`${CARD}.cancel`);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Maya Chen'));
        expect(screen.getTextContent()).not.toContain('New certificate');
        expect(screen.findByTestId(`${CARD}.cancel`)).toBeNull();
        expect(rowSubtitle()).not.toContain('homesJourneys.certificate.checking');
        // The system's pending choice is released.
        expect(device.cancelled.length).toBeGreaterThan(0);
    });
});
