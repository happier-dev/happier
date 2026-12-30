import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { t } from '@/text';
import { AuthenticatedAccountEntryRouteSurface } from '@/components/navigation/accountEntry/AuthenticatedAccountEntryRouteSurface';
import { AUTHENTICATED_ACCOUNT_ENTRY_ROUTE, buildAuthenticatedAccountEntryHref } from '@/components/navigation/accountEntry/authenticatedAccountEntryRoute';
import { AuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createDirectoryHttpFixture } from '@/sync/ops/accountDirectory/accountDirectoryTestFixtures';
import { createServedHomeAccountToken, installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { createSystemTaskRunner } from '@/components/systemTasks/createSystemTaskRunner';
import type { SystemTaskRunner } from '@/components/systemTasks/types';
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
import { ReconcileHomesSheet } from '../reconcile/ReconcileHomesSheet';
import { UseServiceAsHomeSheet } from './UseServiceAsHomeSheet';

installTokenStorageWebPlatformMocks();
installTokenStorageTestIsolation('homes_sheet_removal', { preserveGenerations: true });

const boundary = vi.hoisted(() => ({
    request: vi.fn(),
    startSystemTask: vi.fn<SystemTaskRunner['start']>(),
    push: vi.fn(),
    runner: null as SystemTaskRunner | null,
}));
vi.mock('@/components/systemTasks/systemTasksRuntime', () => ({
    getSystemTasksRunner: () => boundary.runner ?? { start: boundary.startSystemTask },
}));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    router: { push: boundary.push },
}).module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
let restoreBrowser: (() => void) | undefined;
let restoreExecutor: (() => void) | undefined;
beforeEach(() => {
    boundary.push.mockReset();
    boundary.startSystemTask.mockReset();
    boundary.request.mockReset().mockResolvedValue(new Response(null, { status: 404 }));
    setRuntimeFetch((input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        return boundary.request(url.origin, url.pathname, init);
    });
});
afterEach(async () => {
    await screen?.unmount();
    screen = undefined;
    boundary.runner = null;
    restoreExecutor?.();
    restoreBrowser?.();
    resetRuntimeFetch();
    vi.unstubAllGlobals();
});

function installUninstallRecorder(uninstallConfirmed: boolean) {
    const finished = createDeferred<void>();
    const runner = createSystemTaskRunner({
        bridge: {
            start: async () => 'uninstall-task',
            subscribe: async (taskId, listeners) => {
                void finished.promise.then(() => listeners.onResult({
                    protocolVersion: 1, taskId, ok: true, data: { uninstalled: uninstallConfirmed },
                }));
                return () => {};
            },
            cancel: async () => {},
            respond: async () => {},
        },
    });
    boundary.startSystemTask.mockImplementation(runner.start);
    boundary.runner = { ...runner, start: boundary.startSystemTask };
    return finished;
}

async function openRemovalJourney(journey: 'reconcile' | 'service' | 'service-open' | 'oauth', uninstallConfirmed = true) {
    restoreBrowser = (await installBrowserRuntimeForTests({ url: 'https://app.happier.dev/' })).restore;
    const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
    resetServerFeaturesClientForTests();
    await loadSyncSingletonForTests();
    restoreExecutor = await installRealActionExecutorModuleLoader();

    const fixture = createDirectoryHttpFixture({ sameServiceHome: true });
    fixture.state.approval = 'approved';
    const personalUrl = 'https://personal.test';
    const personalIdentity = 'srv_personal';
    const personal = await adoptPersonalHomeProfileAndComplete({
        descriptor: { serverUrl: personalUrl, homeServerIdentityId: personalIdentity },
        source: 'desktop-personal-home',
    });
    const work = await adoptHomeProfile({
        descriptor: fixture.home.connectionDescriptor, source: 'account-directory',
        descriptorAuthority: 'current_connection_observation',
    });
    const personalScope = { serverId: resolveServerProfileScopeId(personal), accountId: 'personal-account' };
    const personalToken = createServedHomeAccountToken(personalScope.accountId);
    await TokenStorage.setCredentialsForServerUrl(personalUrl, personalScope, { token: personalToken });
    await TokenStorage.setCredentialsForServerUrl(work.serverUrl, { serverId: resolveServerProfileScopeId(work) },
        { token: createServedHomeAccountToken(fixture.state.me.accountId) });
    await setActiveServerId(journey === 'service' ? work.id : personal.id, { scope: 'device' });
    await setAccountServiceEndpoint({ url: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId, source: 'user' });

    const freshRead = createDeferred<Response>();
    const switchReady = createDeferred<void>();
    let holdSwitch = false;
    const emptinessAuth: Array<string | null> = [];
    const switchRequests: string[] = [];
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        const isPersonal = endpoint === personalUrl;
        if (path === '/v1/home/emptiness/get') {
            expect(endpoint).toBe(personalUrl);
            emptinessAuth.push(new Headers(init?.headers).get('Authorization'));
            return emptinessAuth.length === 1 ? Response.json({ isEmpty: true }) : freshRead.promise;
        }
        if (endpoint === work.serverUrl && holdSwitch && getActiveServerId() === resolveServerProfileScopeId(work)) {
            switchRequests.push(path);
            await switchReady.promise;
        }
        if (path === '/health' || path === '/v1/auth/ping') return Response.json({ ok: true });
        if (path === '/v1/features' || path === '/v1/features/authenticated') {
            return Response.json({
                ...createRootLayoutFeaturesResponse({ capabilities: {
                    auth: { keyChallenge: { v2: true }, methods: [{ id: 'key_challenge', actions: [{ id: 'login', enabled: true, mode: 'keyed' }] }] },
                    ...(!isPersonal ? { accountDirectory: fixture.service.capability } : {}),
                    serverIdentity: { serverIdentityId: isPersonal ? personalIdentity : fixture.service.serverIdentityId },
                    server: { canonicalServerUrl: endpoint },
                } }),
                ...(!isPersonal ? { homeConnectionDescriptor: fixture.home.connectionDescriptor } : {}),
            });
        }
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
        if (path === '/v1/account/profile' && isPersonal) return Response.json({ id: personalScope.accountId });
        if (path.endsWith('/challenge')) return Response.json({
            challengeId: 'challenge', nonce: 'nonce', issuedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            audience: { origin: endpoint, serverIdentityId: fixture.service.serverIdentityId },
        });
        if (path === '/v1/auth/account-directory') return Response.json({ token: fixture.directoryToken });
        return isPersonal ? new Response(null, { status: 404 })
            : fixture.request(endpoint, path, init).catch(() => new Response(null, { status: 404 }));
    });
    const onClose = vi.fn();
    const entry = {
        service: fixture.service,
        intent: { kind: 'enroll' as const, homeServerIdentityId: fixture.home.homeServerIdentityId },
        returnTo: '/',
    };
    if (journey === 'oauth') {
        const target = { endpoint: entry.service.endpointUrl, serverIdentityId: entry.service.serverIdentityId };
        await expect(TokenStorage.accountDirectoryAuthCredentials.set(target, { token: fixture.directoryToken })).resolves.toBe(true);
        await expect(TokenStorage.recordAccountDirectoryOAuthReturn({
            ...target,
            canonicalServerUrl: target.endpoint,
            entryIntent: entry.intent,
            returnTo: AUTHENTICATED_ACCOUNT_ENTRY_ROUTE,
            accountEntryReturnTo: entry.returnTo,
        }, { expectedCredentialToken: fixture.directoryToken })).resolves.toBe(true);
    }
    const Sheet = journey === 'reconcile' ? ReconcileHomesSheet : UseServiceAsHomeSheet;
    function Host() {
        const [open, setOpen] = React.useState(true);
        const close = () => {
            onClose();
            setOpen(false);
        };
        if (!open) return null;
        return journey === 'oauth'
            ? <AuthenticatedAccountEntryRouteSurface request={entry}
                routeParams={{ ...buildAuthenticatedAccountEntryHref(entry).params, accountServiceReturn: '1' }} onExit={close} />
            : <Sheet onClose={close} />;
    }
    const finished = installUninstallRecorder(uninstallConfirmed);
    screen = await renderScreen(<AuthProvider initialCredentials={null}><Host /></AuthProvider>);
    if (journey === 'reconcile') {
        await vi.waitFor(() => expect(screen?.findByTestId('homes-journeys.remove-empty-personal-home')).not.toBeNull());
    }
    return { personal, personalScope, personalToken, work, onClose, freshRead, switchReady, switchRequests, emptinessAuth,
        finished, delaySwitch: () => { holdSwitch = true; } };
}

it('shows a rejected Home switch and keeps the offer available for a successful retry', async () => {
    const flow = await openRemovalJourney('reconcile');
    const setItem = window.Storage.prototype.setItem;
    const selectionWrite = vi.spyOn(window.Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
        if (key === 'activeServerId' && value === flow.work.id) throw new Error('Home focus storage unavailable');
        setItem.call(this, key, value);
    });
    try {
        await screen!.pressByTestIdAsync('reconcile-homes.use');
        await vi.waitFor(() => expect(selectionWrite).toHaveBeenCalledWith('activeServerId', flow.work.id));
        await vi.waitFor(() => expect(screen!.getTextContent()).toContain(t('connect.homeSavedOpenFailedBody')));
        expect(getActiveServerId()).toBe(resolveServerProfileScopeId(flow.personal));
        expect(flow.onClose).not.toHaveBeenCalled();
        expect(boundary.push).not.toHaveBeenCalled();
        expect(boundary.startSystemTask).not.toHaveBeenCalled();
    } finally {
        selectionWrite.mockRestore();
    }

    flow.freshRead.resolve(Response.json({ isEmpty: false }));
    await screen!.pressByTestIdAsync('reconcile-homes.use');
    await vi.waitFor(() => expect(boundary.push).toHaveBeenCalledWith('/settings/machines/add?path=thisComputer'));
    expect(getActiveServerId()).toBe(resolveServerProfileScopeId(flow.work));
    expect(flow.onClose).toHaveBeenCalledOnce();
});

it.each(['empty', 'nonempty', 'unavailable'] as const)('switches Homes before handling a fresh %s Personal Home read', async (fresh) => {
    const flow = await openRemovalJourney('reconcile');
    flow.delaySwitch();
    await screen!.pressByTestIdAsync('reconcile-homes.use');
    await vi.waitFor(() => expect(flow.switchRequests.length).toBeGreaterThan(0));
    try {
        expect(screen!.findByTestId('reconcile-homes')).not.toBeNull();
        expect(screen!.findByTestId('reconcile-homes.keep-both')?.props.disabled).toBe(true);
        expect(flow.emptinessAuth).toHaveLength(1);
    } finally {
        flow.switchReady.resolve();
    }
    await vi.waitFor(() => expect(flow.emptinessAuth).toEqual(Array(2).fill(`Bearer ${flow.personalToken}`)));
    expect(flow.onClose).not.toHaveBeenCalled();
    expect(getActiveServerId()).toBe(resolveServerProfileScopeId(flow.work));
    flow.freshRead.resolve(fresh === 'unavailable' ? new Response(null, { status: 503 }) : Response.json({ isEmpty: fresh === 'empty' }));
    if (fresh === 'empty') {
        await vi.waitFor(() => expect(boundary.startSystemTask).toHaveBeenCalledWith(
            expect.objectContaining({ kind: 'relay.runtime.uninstall.v1', params: expect.objectContaining({ target: { kind: 'local' } }) }),
            undefined, { accountScope: flow.personalScope },
        ));
        expect(getServerProfileById(flow.personal.id)).not.toBeNull();
        expect(flow.onClose).not.toHaveBeenCalled();
        expect(boundary.push).not.toHaveBeenCalled();
        flow.finished.resolve();
    }
    await vi.waitFor(() => expect(boundary.push).toHaveBeenCalledWith('/settings/machines/add?path=thisComputer'));
    expect(flow.onClose).toHaveBeenCalledOnce();
    expect(getServerProfileById(flow.personal.id) === null).toBe(fresh === 'empty');
    if (fresh !== 'empty') expect(boundary.startSystemTask).not.toHaveBeenCalled();
});

it('opens the enrolled service Home before acting on the selected Personal Home removal', async () => {
    const flow = await openRemovalJourney('service-open');
    const signIn = 'account-service-auth-key_challenge-login-keyed';
    await vi.waitFor(() => expect(screen!.findByTestId(signIn)).not.toBeNull());
    await screen!.pressByTestIdAsync(signIn);
    await act(async () => { screen!.findByTestId('restore-manual-secret-input')!.props.onChangeText('A'.repeat(43)); });
    await screen!.pressByTestIdAsync('restore-manual-submit');
    const open = 'account-service-continuation-home_enrolled-action';
    await vi.waitFor(() => expect(screen!.findByTestId(open), screen!.getTextContent()).not.toBeNull());
    await vi.waitFor(() => expect(screen!.findByTestId('homes-journeys.remove-empty-personal-home')).not.toBeNull());
    const option = screen!.findAll((node) => node.props.accessibilityLabel === t('homesJourneys.removeEmptyPersonalHome')
        && typeof node.props.onValueChange === 'function')[0];
    expect(option.props.value).toBe(false);
    await act(async () => { option.props.onValueChange(true); });
    await screen!.pressByTestIdAsync(open);
    await vi.waitFor(() => expect(getActiveServerId()).toBe(resolveServerProfileScopeId(flow.work)));
    await vi.waitFor(() => expect(flow.emptinessAuth).toHaveLength(2));
    expect(boundary.startSystemTask).not.toHaveBeenCalled();
    flow.freshRead.resolve(Response.json({ isEmpty: true }));
    await vi.waitFor(() => expect(boundary.startSystemTask).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ kind: 'relay.runtime.uninstall.v1' }), undefined, { accountScope: flow.personalScope },
    ));
    flow.finished.resolve();
    await vi.waitFor(() => expect(flow.onClose).toHaveBeenCalledOnce());
});

it.each(['empty', 'declined', 'newly-nonempty', 'unconfirmed-uninstall'] as const)(
    'opens the enrolled Home from an OAuth return with Personal Home outcome %s', async (scenario) => {
    const flow = await openRemovalJourney('oauth', scenario !== 'unconfirmed-uninstall');
    const consent = scenario !== 'declined';
    const open = 'account-service-continuation-home_enrolled-action';
    await vi.waitFor(() => expect(screen!.findByTestId(open), screen!.getTextContent()).not.toBeNull());
    await vi.waitFor(() => expect(screen!.findByTestId('homes-journeys.remove-empty-personal-home')).not.toBeNull());
    const option = screen!.findAll((node) => node.props.accessibilityLabel === t('homesJourneys.removeEmptyPersonalHome')
        && typeof node.props.onValueChange === 'function')[0];
    expect(option.props.value).toBe(false);
    if (consent) await act(async () => { option.props.onValueChange(true); });
    await screen!.pressByTestIdAsync(open);
    await vi.waitFor(() => expect(getActiveServerId()).toBe(resolveServerProfileScopeId(flow.work)));
    if (consent) {
        await vi.waitFor(() => expect(flow.emptinessAuth).toEqual(Array(2).fill(`Bearer ${flow.personalToken}`)));
        expect(boundary.startSystemTask).not.toHaveBeenCalled();
        flow.freshRead.resolve(Response.json({ isEmpty: scenario !== 'newly-nonempty' }));
        if (scenario !== 'newly-nonempty') {
            await vi.waitFor(() => expect(boundary.startSystemTask).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({ kind: 'relay.runtime.uninstall.v1' }), undefined, { accountScope: flow.personalScope },
            ));
            expect(getServerProfileById(flow.personal.id)).not.toBeNull();
            expect(flow.onClose).not.toHaveBeenCalled();
            flow.finished.resolve();
        }
    }
    await vi.waitFor(() => expect(flow.onClose).toHaveBeenCalledOnce());
    expect(getServerProfileById(flow.personal.id) === null).toBe(scenario === 'empty');
    if (!consent) expect(flow.emptinessAuth).toHaveLength(1);
    if (!consent || scenario === 'newly-nonempty') expect(boundary.startSystemTask).not.toHaveBeenCalled();
});

it('preserves the Personal Home when the OAuth continuation cannot open the enrolled Home', async () => {
    const flow = await openRemovalJourney('oauth');
    const open = 'account-service-continuation-home_enrolled-action';
    await vi.waitFor(() => expect(screen!.findByTestId(open), screen!.getTextContent()).not.toBeNull());
    await vi.waitFor(() => expect(screen!.findByTestId('homes-journeys.remove-empty-personal-home')).not.toBeNull());
    const option = screen!.findAll((node) => node.props.accessibilityLabel === t('homesJourneys.removeEmptyPersonalHome')
        && typeof node.props.onValueChange === 'function')[0];
    await act(async () => { option.props.onValueChange(true); });
    const setItem = window.Storage.prototype.setItem;
    const selectionWrite = vi.spyOn(window.Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
        if (key.endsWith(':server-state-v1') && JSON.parse(value).activeServerId === flow.work.id) {
            throw new Error('Home focus storage unavailable');
        }
        setItem.call(this, key, value);
    });
    try {
        expect(getActiveServerId()).toBe(resolveServerProfileScopeId(flow.personal));
        await screen!.pressByTestIdAsync(open);
        await vi.waitFor(() => expect(selectionWrite).toHaveBeenCalledWith(
            expect.stringMatching(/:server-state-v1$/), expect.stringContaining(`"activeServerId":"${flow.work.id}"`),
        ));
        expect(getActiveServerId()).toBe(resolveServerProfileScopeId(flow.personal));
        expect(getServerProfileById(flow.personal.id)).not.toBeNull();
        expect(flow.emptinessAuth).toHaveLength(1);
        expect(boundary.startSystemTask).not.toHaveBeenCalled();
        expect(flow.onClose).not.toHaveBeenCalled();
    } finally {
        selectionWrite.mockRestore();
    }
});

it.each(['back', 'open'] as const)('uses the enrolled Home continuation with %s when that Home is already focused', async (action) => {
    const flow = await openRemovalJourney('service');
    const signIn = 'account-service-auth-key_challenge-login-keyed';
    await vi.waitFor(() => expect(screen!.findByTestId(signIn)).not.toBeNull());
    await screen!.pressByTestIdAsync(signIn);
    await act(async () => { screen!.findByTestId('restore-manual-secret-input')!.props.onChangeText('A'.repeat(43)); });
    await screen!.pressByTestIdAsync('restore-manual-submit');
    const button = action === 'back' ? 'account-service-continuation-home_enrolled-secondary-action'
        : 'account-service-continuation-home_enrolled-action';
    await vi.waitFor(() => expect(screen!.findByTestId(button), screen!.getTextContent()).not.toBeNull());
    await vi.waitFor(() => expect(screen!.findByTestId('homes-journeys.remove-empty-personal-home')).not.toBeNull());
    const option = screen!.findAll((node) => node.props.accessibilityLabel === t('homesJourneys.removeEmptyPersonalHome')
        && typeof node.props.onValueChange === 'function')[0];
    expect(option.props.value).toBe(false);
    await act(async () => { option.props.onValueChange(true); });
    await screen!.pressByTestIdAsync(button);
    if (action === 'back') {
        await vi.waitFor(() => expect(flow.onClose).toHaveBeenCalledOnce());
        expect(flow.emptinessAuth).toHaveLength(1);
        expect(boundary.startSystemTask).not.toHaveBeenCalled();
        expect(getServerProfileById(flow.personal.id)).not.toBeNull();
        return;
    }
    await vi.waitFor(() => expect(flow.emptinessAuth).toEqual(Array(2).fill(`Bearer ${flow.personalToken}`)));
    expect(flow.onClose).not.toHaveBeenCalled();
    flow.freshRead.resolve(Response.json({ isEmpty: true }));
    await vi.waitFor(() => expect(boundary.startSystemTask).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'relay.runtime.uninstall.v1' }), undefined, { accountScope: flow.personalScope },
    ));
    expect(flow.onClose).not.toHaveBeenCalled();
    expect(getServerProfileById(flow.personal.id)).not.toBeNull();
    flow.finished.resolve();
    await vi.waitFor(() => expect(flow.onClose).toHaveBeenCalledOnce());
    expect(getServerProfileById(flow.personal.id)).toBeNull();
    expect(getActiveServerId()).toBe(resolveServerProfileScopeId(flow.work));
});

it('Back before service authentication preserves an empty Personal Home while another Home is focused', async () => {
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

    await vi.waitFor(() => expect(screen?.findByTestId('account-service-auth-back')).not.toBeNull());
    expect(screen?.findByTestId('homes-journeys.remove-empty-personal-home')).toBeNull();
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
