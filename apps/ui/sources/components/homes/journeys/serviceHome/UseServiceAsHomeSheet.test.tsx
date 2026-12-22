import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { AuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createDirectoryHttpFixture } from '@/sync/ops/accountDirectory/accountDirectoryTestFixtures';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import {
    adoptHomeProfile,
    adoptPersonalHomeProfileAndComplete,
    getActiveServerId,
    getServerProfileById,
    resolveServerProfileScopeId,
    setAccountServiceEndpoint,
    setActiveServerId,
} from '@/sync/domains/server/serverProfiles';

import { HomeAddForm } from '../../add/HomeAddForm';
import { UseServiceAsHomeSheet } from './UseServiceAsHomeSheet';

installTokenStorageWebPlatformMocks();

const boundary = vi.hoisted(() => ({ request: vi.fn(), startSystemTask: vi.fn() }));
vi.mock('@/components/systemTasks/systemTasksRuntime', () => ({
    getSystemTasksRunner: () => ({ start: boundary.startSystemTask }),
}));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
let restoreBrowser: (() => void) | undefined;
let restoreExecutor: (() => void) | undefined;
beforeEach(() => {
    boundary.request.mockReset().mockResolvedValue(new Response(null, { status: 404 }));
    setRuntimeFetch((input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        return boundary.request(url.origin, url.pathname, init);
    });
});
afterEach(async () => {
    await screen?.unmount();
    screen = undefined;
    restoreExecutor?.();
    restoreBrowser?.();
    resetRuntimeFetch();
    vi.unstubAllGlobals();
});

it('Back before service authentication preserves an offered empty Personal Home while another Home is focused', async () => {
    restoreBrowser = (await installBrowserRuntimeForTests({ url: 'https://app.happier.dev/' })).restore;
    boundary.request.mockReset();
    boundary.startSystemTask.mockReset();
    await loadSyncSingletonForTests();
    restoreExecutor = await installRealActionExecutorModuleLoader();

    const fixture = createDirectoryHttpFixture();
    const personal = await adoptPersonalHomeProfileAndComplete({
        descriptor: fixture.home.connectionDescriptor,
        source: 'desktop-personal-home',
        descriptorAuthority: 'current_connection_observation',
    });
    const other = await adoptHomeProfile({
        descriptor: { ...fixture.home.connectionDescriptor, homeServerIdentityId: 'srv_other_home',
            canonicalServerUrl: 'https://other-home.test', endpoints: [{ kind: 'https', url: 'https://other-home.test' }] },
        source: 'account-directory', descriptorAuthority: 'current_connection_observation',
    });
    await TokenStorage.setCredentialsForServerUrl(personal.serverUrl,
        { serverId: resolveServerProfileScopeId(personal) }, { token: fixture.token });
    await setActiveServerId(other.id, { scope: 'device' });
    await setAccountServiceEndpoint({ url: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId, source: 'user' });
    const focusAtEntry = getActiveServerId();
    const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/v1/home/emptiness/get') return json({ isEmpty: true });
        if (path === '/health') return json({ status: 'ok' });
        if (path === '/v1/auth/ping') return json({ ok: true });
        if (path === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 1 });
        if (path === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v2/account/settings') return json({ content: { t: 'plain', v: {} }, version: 1 });
        if ((path === '/v1/features' || path === '/v1/features/authenticated') && (endpoint === personal.serverUrl || endpoint === other.serverUrl)) {
            return json(createRootLayoutFeaturesResponse({ capabilities: {
                serverIdentity: { serverIdentityId: endpoint === personal.serverUrl ? personal.serverIdentityId! : other.serverIdentityId! },
                server: { canonicalServerUrl: endpoint },
            } }));
        }
        if (path === '/v1/features' || path === '/v1/features/authenticated') return json(createRootLayoutFeaturesResponse({ capabilities: {
            auth: { keyChallenge: { v2: true }, methods: [{ id: 'key_challenge', actions: [{ id: 'login', enabled: true, mode: 'keyed' }] }] },
            accountDirectory: fixture.service.capability,
            serverIdentity: { serverIdentityId: fixture.service.serverIdentityId },
            server: { canonicalServerUrl: fixture.service.endpointUrl },
        } }));
        return fixture.request(endpoint, path, init);
    });
    const onDone = vi.fn();
    screen = await renderScreen(<AuthProvider initialCredentials={null}><UseServiceAsHomeSheet onClose={onDone} /></AuthProvider>);

    await vi.waitFor(() => expect(screen?.findByTestId('homes-journeys.remove-empty-personal-home')).not.toBeNull());
    await vi.waitFor(() => expect(screen?.findByTestId('account-service-auth-back')).not.toBeNull());
    await screen.pressByTestIdAsync('account-service-auth-back');

    expect(onDone).toHaveBeenCalledOnce();
    expect(getActiveServerId()).toBe(focusAtEntry);
    expect(getServerProfileById(personal.id)).not.toBeNull();
    expect(await TokenStorage.getCredentialsForServerUrl(personal.serverUrl, { serverId: resolveServerProfileScopeId(personal) })).not.toBeNull();
    expect(boundary.startSystemTask).not.toHaveBeenCalled();
});

it('opens Add a Home service sign-in with one directory discovery and one exact flow read', async ({ onTestFailed }) => {
    const phases: string[] = [];
    onTestFailed(() => {
        console.info(`Add a Home test phases: ${phases.join(', ')}. HTTP paths: ${boundary.request.mock.calls.map(([, path]) => path).join(', ')}`);
    });
    restoreBrowser = (await installBrowserRuntimeForTests({ url: 'https://app.happier.dev/' })).restore;
    const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
    resetServerFeaturesClientForTests();
    const fixture = createDirectoryHttpFixture();
    const { endpointUrl, serverIdentityId, capability } = fixture.service;
    const features = createRootLayoutFeaturesResponse({ capabilities: {
        auth: { keyChallenge: { v2: true }, methods: [{ id: 'key_challenge', actions: [{ id: 'login', enabled: true, mode: 'keyed' }] }] },
        accountDirectory: capability,
        serverIdentity: { serverIdentityId },
        server: { canonicalServerUrl: endpointUrl },
    } });
    boundary.request.mockReset();
    boundary.request.mockImplementation(async (origin: string, path: string, init?: RequestInit) => {
        if (origin === endpointUrl && path === '/v1/features') return Response.json(features);
        if (origin !== endpointUrl) return new Response(null, { status: 404 });
        return fixture.request(origin, path, init);
    });
    phases.push('directory HTTP fixture ready');
    await loadSyncSingletonForTests();
    await setAccountServiceEndpoint({ url: endpointUrl, serverIdentityId, source: 'user' });
    phases.push('sign-in service selected');

    const entryReads = () => boundary.request.mock.calls.filter(([origin, path]) =>
        origin === endpointUrl && path === '/v1/auth/entry').length;
    const before = entryReads();
    const onClose = vi.fn();
    screen = await renderScreen(<AuthProvider initialCredentials={null}>
        <HomeAddForm layout="sheet" testID="add-home" initialPath="use_service_as_home" onClose={onClose} />
    </AuthProvider>);
    phases.push('Add a Home mounted');
    await vi.waitFor(() => expect(screen?.findByTestId('account-service-auth-back')).not.toBeNull());
    phases.push('exact sign-in flow visible');
    expect(entryReads() - before).toBe(2);
    await screen.pressByTestIdAsync('account-service-auth-back');
    expect(onClose).toHaveBeenCalledOnce();
});
