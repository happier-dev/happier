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
        // The chosen certificate is still being checked with the Home.
        prepareBinding() { return new Promise(() => {}); },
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
const CARD = 'settings.homes.home.certificate.card';

beforeEach(async () => {
    await home.reset();
    device.bindings.clear();
    device.cancelled.length = 0;
    await home.addHome({ name: 'Harbor', serverUrl: ORIGIN, accountId: null, active: true });
});

afterEach(async () => {
    standardCleanup();
    await home.reset();
});

describe('Replacing a saved Home’s certificate on this device', () => {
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
