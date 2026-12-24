import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';

const LOCAL_PORT = 49_161;
// The device's certificate store and the local endpoint it dials with: held outside the App.
const device = vi.hoisted(() => ({
    certificate: true,
    async prepareBinding() {
        return device.certificate ? { status: 'ready', bindingId: 'approved' } : { status: 'unbound' };
    },
    async startEndpoint() { return { handle: '1', port: 49_161, capability: 'local-header' }; },
    async stopEndpoint() {},
    async isEndpointListening() { return device.certificate; },
    async removeBinding() {
        device.certificate = false;
        return { status: 'removed', previousBindingId: 'approved' };
    },
}));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({ homeClientCertificateNative: device }));
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const { installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { createHomeGovernanceHarness } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const homes = createHomeGovernanceHarness();
const connection = await import('./connectionManager');
const runtime = await import('@/sync/domains/server/serverRuntime');
const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
const { storage } = await import('@/sync/domains/state/storageStore');
const { removeHomeClientCertificate } = await import('@/sync/runtime/homeClientCertificates/runtime');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');

beforeEach(async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
    device.certificate = true;
    await homes.reset();
});
afterEach(async () => {
    await connection.disconnectActiveServerConnection();
    const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    await resetServerReachabilitySupervisors();
    await homes.reset();
});

it('says a certificate is needed after the person removes the one the open Home requires', async () => {
    const serverUrl = 'https://gateway.example.test';
    const serverId = await homes.addHome({ name: 'gateway', serverUrl, accountId: 'account-gateway', active: false });
    const homeServerIdentityId = 'srv_gateway';
    // A Home that also offers Iroh proves itself again over HTTPS before it is used.
    await adoptHomeProfile({ source: 'url', descriptor: {
        v: 1, homeServerIdentityId, canonicalServerUrl: serverUrl, revision: 1, endpoints: [
            { kind: 'https', url: serverUrl },
            { kind: 'iroh', endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test/'] },
        ],
    } });
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.origin === `http://127.0.0.1:${LOCAL_PORT}`) {
            if (url.pathname.startsWith('/v1/features')) {
                return Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: homeServerIdentityId } } }));
            }
            return await homes.request(`${serverUrl}${url.pathname}${url.search}`, init);
        }
        if (url.origin !== serverUrl) return await homes.request(input, init);
        return new Response('<html><body><h1>400 Bad Request</h1>No required SSL certificate was sent</body></html>',
            { status: 400, headers: { 'Content-Type': 'text/html' } });
    });
    await runtime.setActiveServer({ serverId });
    await connection.switchConnectionToActiveServer();
    expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(true);

    await expect(removeHomeClientCertificate(serverUrl)).resolves.toBeNull();

    await vi.waitFor(() => expect(storage.getState().homeAdmission?.verdict).toEqual({
        kind: 'refused', code: 'client_certificate_required', retryable: false,
    }));
    expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(false);
});
