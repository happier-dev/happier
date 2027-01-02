import React from 'react';
import { createHash } from 'node:crypto';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, renderScreen as renderTestkitScreen, standardCleanup } from '@/dev/testkit';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { installAccountCommonModuleMocks } from './accountTestHelpers';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { ActionsSettingsV1Schema, setActionApprovalOverride, type ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import type { AuthCredentials } from '@/auth/storage/authCredentials';
import { ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS } from '@/dev/testkit/fixtures/accountToken';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { AuthEntryProjectionV1Schema, type AuthEntryProjectionV1 } from '@happier-dev/protocol/auth/entry';

type AuthEntryHttpReply = Readonly<{ status: 200; body: AuthEntryProjectionV1 }>
    | Readonly<{ status: 404 | 503 }>;

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shared = vi.hoisted(() => ({
    canOpenURL: vi.fn(async () => true),
    openURL: vi.fn(async () => true),
    pendingConnectAtRequest: null as Awaited<ReturnType<typeof TokenStorage.getPendingExternalConnect>>,
    authEntryReply: { current: { status: 404 } as AuthEntryHttpReply },
    readAuthEntryReply: vi.fn(async (_request?: Readonly<{ signal?: AbortSignal | null }>): Promise<AuthEntryHttpReply> => shared.authEntryReply.current),
    featuresResponse: { current: null as ReturnType<typeof createRootLayoutFeaturesResponse> | null },
    routerPush: vi.fn(),
    connectFailure: false,
}));

installAccountCommonModuleMocks({
    icons: () => ({
        Ionicons: 'Ionicons',
    }),
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({ confirmResult: true }).module;
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ router: { push: shared.routerPush } }).module;
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock();
    },
});

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

vi.mock('expo-image', () => ({
    Image: 'Image',
}));

// The second browser window is the boundary: what it hands back when it answers or closes.
vi.mock('expo-web-browser', () => ({ openAuthSessionAsync: vi.fn(), dismissAuthSession: vi.fn(), maybeCompleteAuthSession: vi.fn() }));

let mountedScreen: Awaited<ReturnType<typeof renderTestkitScreen>> | undefined;

async function renderScreen(...args: Parameters<typeof renderTestkitScreen>) {
    mountedScreen = await renderTestkitScreen(...args);
    return mountedScreen;
}

/** An action in the linked certificate row's menu (Replace, Disconnect from account). */
function certificateMenuAction(id: 'replace' | 'disconnect') {
    const menu = mountedScreen?.root.findAll(node =>
        node.props?.overflowTriggerTestID === 'settings-account-identity-mtls-options' && Array.isArray(node.props?.actions))[0];
    return (menu?.props.actions as readonly { id: string; disabled?: boolean; subtitle?: string; onPress?: () => unknown }[] | undefined)
        ?.find(action => action.id === id);
}

function itemProps() {
    // React 19's renderer exposes a memo component's underlying function in the tree.
    const renderedType = (Item as unknown as { type: React.ElementType }).type;
    return mountedScreen?.root.findAllByType(renderedType).map((item) => item.props) ?? [];
}

function inlineActionProps(node: React.ReactNode) {
    if (!React.isValidElement(node)) return undefined;
    const props = node.props;
    if (typeof props !== 'object' || props === null || !('onPress' in props) || typeof props.onPress !== 'function') {
        return undefined;
    }
    return props;
}

const { Linking } = await import('react-native');
const { Item } = await import('@/components/ui/lists/Item');
await import('@/sync/syncEngine');
const { ProviderIdentityItems, resetProviderCatalogForTests } = await import('./ProviderIdentityItems');
const { AccountCertificateIdentityItem } = await import('./AccountCertificateIdentityItem');
const { useAccountCertificateIdentity } = await import('./useAccountCertificateIdentity');
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { resetServerFeaturesClientForTests, getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const accountId = 'identity-test-account';
const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };

async function runCertificateMcpAction(serverId: string, intent: 'connect' | 'replace', settings: ActionsSettingsV1) {
    const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
    const { buildUiActionDispatchRequestV1 } = await import('@happier-dev/protocol/actions/clientDispatchV1');
    const { createUiClientActionReverseHandler } = await import('@/sync/ops/actions/clientActionReverseDispatch');
    const receive = createUiClientActionReverseHandler({ serverId, accountId, isCurrent: () => true });
    const signal = new AbortController().signal;
    const caller = createActionExecutor({ clientActionExecute: async request => {
        const envelope = buildUiActionDispatchRequestV1(request);
        return (await receive(JSON.parse(JSON.stringify(envelope)), { signal })).execution;
    }, readActionsSettings: () => settings, approvalsCreate: async () => ({ artifactId: 'certificate-ask' }) });
    return await caller.execute('account.identity.connect', { provider: 'mtls', intent }, {
        surface: 'mcp', authority: 'account_automation', runtimeAccountId: accountId, serverId, signal,
        actionRequestId: 'certificate-mcp-action',
    });
}

function restoreHome(serverUrl: string, additionalRequestOrigins: readonly string[] = [], certificate?: Readonly<{
    settings: ReturnType<typeof setActionApprovalOverride>;
    request: (path: string, init?: RequestInit) => Response | undefined;
    credentials?: AuthCredentials;
}>) {
    return restoreServerAccountForTest({
        serverUrl,
        credentials: certificate?.credentials ?? credentials,
        additionalRequestOrigins,
        ...(certificate ? { serverIdentityId: 'srv_certificate_identity_test' } : {}),
        request: async (input, init) => {
            const url = new URL(String(input));
            const path = url.pathname;
            if (certificate) {
                if (path === '/v2/account/settings') {
                    return Response.json({ content: { t: 'plain', v: { actionsSettingsV1: certificate.settings } }, version: 1 });
                }
                const answer = certificate.request(path, init);
                if (answer) return answer;
            }
            if (path === '/v1/account/profile') return Response.json(AccountProfileSchema.parse({ id: accountId }));
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/auth/entry') {
                const result = await shared.readAuthEntryReply({ signal: init?.signal });
                return result.status === 200
                    ? Response.json(AuthEntryProjectionV1Schema.parse(result.body))
                    : Response.json({}, { status: result.status });
            }
            if (path === '/v1/features' || path === '/v1/features/authenticated') {
                return Response.json(FeaturesResponseSchema.parse(shared.featuresResponse.current));
            }
            if (path.startsWith('/v1/connect/external/')) {
                shared.pendingConnectAtRequest = await TokenStorage.getPendingExternalConnect();
                // Current connect route failures use the global server error projection.
                if (shared.connectFailure) return Response.json({
                    error: 'Internal Server Error',
                    message: 'An unexpected error occurred',
                    statusCode: 500,
                }, { status: 500 });
                return Response.json({ url: path.includes('/github/') ? 'javascript:alert(1)' : 'https://auth.example.test/connect' });
            }
            return createEmptyAccountBootstrapHttpResponse(path + url.search, init);
        },
    });
}

const linkedCertificateProfile = {
    ...profileDefaults,
    linkedProviders: [{
        id: 'mtls', login: 'synthetic-subject', displayName: 'Private synthetic certificate name',
        avatarUrl: null, profileUrl: null, showOnProfile: false,
    }],
    linkedIdentityManagementV1: [{
        v: 1, providerId: 'mtls',
        descriptor: { displayName: 'Company certificate', iconHint: null, source: 'built_in' },
        managedBy: null, requiredByTeams: [], canDisconnect: false, disconnectReason: 'last_login_method',
        canPublishProfile: false, publishProfileReason: 'management_unavailable',
    }],
} satisfies typeof profileDefaults;

describe('ProviderIdentityItems', () => {
    const initialStorageState = storage.getState();
    const connections: Awaited<ReturnType<typeof restoreHome>>[] = [];

    beforeEach(async () => {
        mountedScreen = undefined;
        resetProviderCatalogForTests();
        shared.canOpenURL.mockClear();
        shared.openURL.mockClear();
        // The system browser, on the Linking the page itself holds.
        vi.spyOn(Linking, 'canOpenURL').mockImplementation(shared.canOpenURL);
        vi.spyOn(Linking, 'openURL').mockImplementation(shared.openURL);
        shared.routerPush.mockClear();
        shared.readAuthEntryReply.mockReset();
        shared.readAuthEntryReply.mockImplementation(async () => shared.authEntryReply.current);
        shared.authEntryReply.current = { status: 404 };
        shared.featuresResponse.current = createRootLayoutFeaturesResponse();
        shared.connectFailure = false;
        shared.pendingConnectAtRequest = null;
        resetServerFeaturesClientForTests();
        connections.push(await restoreHome('https://home-a.example.test', ['https://home-b.example.test']));
    });

    afterEach(async () => {
        vi.useRealTimers();
        await standardCleanup();
        while (connections.length > 0) await connections.pop()?.dispose();
        resetServerFeaturesClientForTests();
        storage.setState(initialStorageState, true);
    });
    it.each([
        { intent: 'connect', policy: 'ask', consent: true, surface: 'ui' },
        { intent: 'connect', policy: 'allow', consent: true, surface: 'ui' },
        { intent: 'connect', policy: 'deny', consent: true, surface: 'ui' },
        { intent: 'replace', policy: 'ask', consent: true, surface: 'ui' },
        { intent: 'replace', policy: 'default', consent: false, surface: 'ui' },
        { intent: 'connect', policy: 'ask', consent: true, surface: 'mcp' },
        { intent: 'connect', policy: 'default', consent: true, surface: 'mcp' },
        { intent: 'connect', policy: 'allow', consent: true, surface: 'mcp' },
        { intent: 'replace', policy: 'allow', consent: true, surface: 'mcp' },
    ] as const)('uses the $surface Action for certificate $intent with $policy and consent $consent', async ({ intent, policy, consent, surface }) => {
        const disposeExecutor = await installRealActionExecutorModuleLoader();
        const { Modal } = await import('@/modal');
        const confirm = vi.spyOn(Modal, 'confirm');
        const show = vi.spyOn(Modal, 'show');
        const events: string[] = [];
        let proofHash: string;
        // The review sheet is answered at the modal host; what it shows is the certificate the Home verified.
        confirm.mockImplementation(async () => {
            const review = (show.mock.calls.at(-1)?.[0].props as { review?: { displayName: string | null } } | undefined)?.review;
            events.push('review:' + review?.displayName);
            return consent;
        });
        vi.stubGlobal('location', { origin: 'https://certificate-home.example.test' });
        try {
            const actionId = 'account.identity.connect';
            const defaults = { v: 1 as const, actions: {} };
            const settings = policy === 'default' ? defaults : policy === 'deny'
                ? ActionsSettingsV1Schema.parse({ ...defaults, actions: { [actionId]: { enabled: false } } })
                : setActionApprovalOverride({ settings: defaults, actionId, surface, approvalRequired: policy === 'ask' });
            shared.authEntryReply.current = { status: 200, body: {
                v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
                actions: [{
                    kind: 'authenticate', methodId: 'mtls', action: 'connect', mode: 'either', origin: 'home',
                    presentation: { displayName: 'Company certificate' },
                }],
            } };
            const connection = await restoreHome('https://certificate-home.example.test', [], {
                settings,
                request: (path, init) => {
                    if (path === '/v1/auth/mtls') {
                        const body = JSON.parse(String(init?.body));
                        expect(body).toEqual({ purpose: `account_identity_${intent}`, proofHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
                        proofHash = body.proofHash;
                        events.push('preview');
                        return Response.json({ success: true, pending: 'pending-synthetic-certificate', intent,
                            identity: { displayName: 'Verified certificate name' } });
                    }
                    if (path === '/v1/auth/mtls/claim') {
                        const body = JSON.parse(String(init?.body));
                        expect(body).toEqual({ purpose: `account_identity_${intent}`, code: 'pending-synthetic-certificate', proof: expect.any(String) });
                        expect(createHash('sha256').update(body.proof).digest('hex')).toBe(proofHash);
                        events.push(intent);
                        return Response.json({ success: true, connected: true });
                    }
                },
            });
            connections.push(connection);
            const { sync } = await import('@/sync/sync');
            await sync.refreshAccountSettingsFromServer(1, storage.getState().settingsScope);
            const admittedSettings = storage.getState().settings.actionsSettingsV1;
            expect(admittedSettings).toMatchObject(settings);
            if (policy === 'default') expect(admittedSettings?.actions[actionId]).toBeUndefined();
            if (surface === 'mcp') {
                // An Agent gets the ordinary question. Once the person allows it, the App goes straight on with the certificate.
                const result = await runCertificateMcpAction(connection.serverId, intent, settings);
                expect(result).toMatchObject(policy === 'allow' ? { ok: true, result: { connected: true } }
                    : { ok: true, result: { kind: 'approval_request_created', artifactId: 'certificate-ask', actionId } });
                expect(JSON.stringify(result)).not.toContain('pending-synthetic-certificate');
            } else {
                await renderScreen(<ProviderIdentityItems profile={intent === 'replace' ? linkedCertificateProfile : profileDefaults}
                    credentials={credentials} applyProfile={() => {}} returnTo="/settings/account" />);
                // Connect is the unlinked row's button; Replace sits in the linked row's menu.
                const connectButton = () => mountedScreen?.root.findAllByProps({ testID: 'settings-account-identity-mtls-connect' })
                    .find(node => typeof node.props.onPress === 'function')?.props;
                const button = () => intent === 'connect' ? connectButton() : certificateMenuAction('replace');
                await vi.waitFor(() => expect(button()).toMatchObject({ disabled: false }));
                await act(async () => { button()?.onPress?.(); });
                await vi.waitFor(() => {
                    if (intent === 'connect') expect(connectButton()?.loading).toBe(false);
                    else expect(button()).toMatchObject({ disabled: false });
                });
            }
            expect(events).toEqual(policy === 'deny' || (surface === 'mcp' && policy !== 'allow') ? [] : [
                'preview', ...(policy === 'ask' || policy === 'default' ? ['review:Verified certificate name'] : []), ...(consent ? [intent] : []),
            ]);
        } finally {
            vi.unstubAllGlobals();
            confirm.mockRestore();
            show.mockRestore();
            disposeExecutor();
        }
    });

    it.each([
        // The Home answers a code that is too old with 401, and the App renews its sign-in on the way.
        { ending: 'answers with an expired check', message: 'settingsAccount.certificateCheckExpired' },
        { ending: 'closes without an answer', message: 'settingsAccount.certificateWindowClosed' },
        { ending: 'never opens, because the Home may not return to this address', message: 'settingsAccount.certificateReturnRefused' },
    ])('stops Connect and says what happened when the second window $ending', async ({ ending, message }) => {
        const { openAuthSessionAsync } = await import('expo-web-browser');
        const disposeExecutor = await installRealActionExecutorModuleLoader();
        const { Modal } = await import('@/modal');
        const confirm = vi.spyOn(Modal, 'confirm').mockImplementation(async (_title, _message, options) => {
            await options?.beforeConfirm?.();
            return true;
        });
        const home = 'https://certificate-home.example.test';
        const callback = 'https://app.example.test/mtls?accountIdentity=1';
        vi.stubGlobal('location', new URL('https://app.example.test/settings/account'));
        if (!ending.startsWith('never opens')) vi.mocked(openAuthSessionAsync).mockResolvedValueOnce(ending === 'closes without an answer'
            ? { type: 'dismiss' as never } : { type: 'success', url: `${callback}&code=code-older-than-a-minute` });
        try {
            shared.authEntryReply.current = { status: 200, body: {
                v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
                actions: [{
                    kind: 'authenticate', methodId: 'mtls', action: 'connect', mode: 'either', origin: 'home',
                    presentation: { displayName: 'Company certificate' },
                }],
            } };
            // One sign-in, whose token the Home renews.
            const signIn = { currentAccount: true, signInId: 'certificate-sign-in' } as const;
            const renewedToken = createAccountTokenForTests(accountId, { ...signIn, expiresAtSeconds: ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS + 1 });
            connections.push(await restoreHome(home, [], {
                settings: setActionApprovalOverride({ settings: { v: 1, actions: {} }, actionId: 'account.identity.connect', surface: 'ui', approvalRequired: true }),
                credentials: { token: createAccountTokenForTests(accountId, signIn), refreshCredential: 'refresh-credential-before' },
                request: path => {
                    if (path === '/v1/auth/mtls/start') return ending.startsWith('never opens')
                        ? Response.json({ error: 'invalid-returnTo' }, { status: 400 })
                        : Response.json({ startUrl: `${home}/v1/auth/mtls/start?handoffReference=reference` });
                    if (path === '/v1/auth/mtls') return Response.json({ error: 'invalid-code' }, { status: 401 });
                    if (path === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1) {
                        return Response.json({ token: renewedToken, refreshCredential: 'refresh-credential-after' });
                    }
                },
            }));
            await renderScreen(<ProviderIdentityItems profile={profileDefaults} credentials={credentials} applyProfile={() => {}} returnTo="/settings/account" />);
            const connectButton = () => mountedScreen?.root.findAllByProps({ testID: 'settings-account-identity-mtls-connect' })
                .find(node => typeof node.props.onPress === 'function')?.props;
            await vi.waitFor(() => expect(connectButton()).toMatchObject({ disabled: false }));
            await act(async () => { connectButton()?.onPress?.(); });
            await vi.waitFor(() => expect(mountedScreen?.getTextContent()).toContain(message));
            await vi.waitFor(() => expect(connectButton()).toMatchObject({ disabled: false, loading: false }));
        } finally {
            vi.unstubAllGlobals();
            confirm.mockRestore();
            disposeExecutor();
        }
    });

    it('confirms an eligible Disconnect through the Account Action', async () => {
        const disposeExecutor = await installRealActionExecutorModuleLoader();
        const { Modal } = await import('@/modal');
        const confirm = vi.spyOn(Modal, 'confirm');
        const events: string[] = [];
        confirm.mockImplementation(async () => { events.push('review'); return true; });
        try {
            const actionId = 'account.identity.disconnect';
            const settings = setActionApprovalOverride({
                settings: { v: 1, actions: {} }, actionId, surface: 'ui', approvalRequired: true,
            });
            const connection = await restoreHome('https://certificate-home.example.test', [], {
                settings,
                request: (path, init) => {
                    if (path === '/v1/connect/external/mtls') {
                        expect(init?.method).toBe('DELETE');
                        events.push('disconnect');
                        return Response.json({ success: true });
                    }
                    if (path === '/v1/auth/mtls') throw new Error('Disconnect requested fresh certificate evidence');
                },
            });
            connections.push(connection);
            shared.authEntryReply.current = { status: 200, body: {
                v: 1, state: 'ready', scope: { kind: 'home' }, actions: [], autoRedirect: null,
            } };
            const { sync } = await import('@/sync/sync');
            await sync.refreshAccountSettingsFromServer(1, storage.getState().settingsScope);
            expect(storage.getState().settings.actionsSettingsV1).toMatchObject(settings);
            const management = linkedCertificateProfile.linkedIdentityManagementV1[0];
            await renderScreen(<ProviderIdentityItems profile={{
                ...linkedCertificateProfile,
                linkedIdentityManagementV1: [{ ...management, canDisconnect: true, disconnectReason: null }],
            }} credentials={credentials} applyProfile={() => {}} returnTo="/settings/account" />);
            const button = () => certificateMenuAction('disconnect');
            await vi.waitFor(() => expect(button()).toMatchObject({ disabled: false }));
            expect(itemProps().find(item => item.title === 'Company certificate')?.subtitle)
                .toBe('settingsAccount.certificateConnected');
            await act(async () => { button()?.onPress?.(); });
            await vi.waitFor(() => expect(events).toEqual(['review', 'disconnect']));
            expect(events).toEqual(['review', 'disconnect']);
        } finally {
            confirm.mockRestore();
            disposeExecutor();
        }
    });

    it('keeps certificate state and actions stable across equivalent profile renders', async () => {
        const disposeExecutor = await installRealActionExecutorModuleLoader();
        const requests: string[] = [];
        try {
            const settings = setActionApprovalOverride({
                settings: { v: 1, actions: {} }, actionId: 'account.identity.disconnect', surface: 'ui', approvalRequired: true,
            });
            connections.push(await restoreHome('https://certificate-home.example.test', [], {
                settings,
                request: (path, init) => {
                    if (path === '/v1/connect/external/mtls') {
                        requests.push(`${init?.method} ${path}`);
                        return Response.json({ success: true });
                    }
                    if (path.startsWith('/v1/auth/mtls')) throw new Error('Disconnect requested fresh certificate evidence');
                },
            }));
            shared.authEntryReply.current = { status: 200, body: {
                v: 1, state: 'ready', scope: { kind: 'home' }, actions: [], autoRedirect: null,
            } };
            const { sync } = await import('@/sync/sync');
            await sync.refreshAccountSettingsFromServer(1, storage.getState().settingsScope);
            const management = linkedCertificateProfile.linkedIdentityManagementV1[0];
            const identityItems = (canDisconnect: boolean) => <ProviderIdentityItems profile={{
                ...linkedCertificateProfile,
                linkedIdentityManagementV1: [{ ...management, canDisconnect, disconnectReason: canDisconnect ? null : management.disconnectReason }],
            }} credentials={credentials} applyProfile={() => {}} returnTo="/settings/account" />;
            const screen = await renderScreen(identityItems(false));
            const certificateInput = () => screen.findByType(AccountCertificateIdentityItem).props as Parameters<typeof useAccountCertificateIdentity>[0];
            await vi.waitFor(() => expect(certificateMenuAction('disconnect')).toMatchObject({ disabled: true }));
            const published = vi.fn();
            const hook = await renderHook(input => {
                const state = useAccountCertificateIdentity(input);
                React.useLayoutEffect(() => { published(state); }, [state]);
                return state;
            }, { initialProps: certificateInput() });
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({
                ready: true, canDisconnect: false, disconnectReason: 'last_login_method',
            }));

            const before = hook.getCurrent();
            published.mockClear();
            await screen.update(identityItems(false));
            const afterFirst = await hook.rerender(certificateInput());
            await screen.update(identityItems(false));
            const afterSecond = await hook.rerender(certificateInput());
            const equalRenderPublications = published.mock.calls.length;
            expect(requests).toEqual([]);

            await screen.update(identityItems(true));
            const enabled = await hook.rerender(certificateInput());
            expect(enabled).toMatchObject({ canDisconnect: true, disconnectReason: null });
            await act(async () => { enabled.disconnect(); });
            await vi.waitFor(() => {
                expect(requests).toEqual(['DELETE /v1/connect/external/mtls']);
                expect(hook.getCurrent()).toMatchObject({ pending: null, failure: null });
            });

            expect(equalRenderPublications).toBe(0);
            expect(afterFirst).toBe(before);
            expect(afterSecond).toBe(before);
        } finally {
            disposeExecutor();
        }
    });

    describe('while the certificate is the last way to sign in', () => {
        const offer = (methodId: string, action: 'login' | 'connect', displayName: string, extra: { passwordReset?: 'email' } = {}) => ({
            kind: 'authenticate' as const, methodId, action, mode: action === 'connect' ? 'either' as const : 'keyless' as const,
            origin: 'home' as const, presentation: { displayName }, ...extra,
        });
        const passwordWithMail = [offer('email_password', 'login', 'Email and password', { passwordReset: 'email' }), offer('email_password', 'connect', 'Email and password')];
        const passwordWithoutMail = [offer('email_password', 'login', 'Email and password'), offer('email_password', 'connect', 'Email and password')];
        const workforce = [offer('workforce', 'login', 'Acme Workforce'), offer('workforce', 'connect', 'Acme Workforce')];
        const row = () => itemProps().find(item => item.title === 'Company certificate');
        const addAnotherWay = () => mountedScreen?.root.findAllByProps({ testID: 'settings-account-identity-mtls-add-another-way' })
            .find(node => typeof node.props.onPress === 'function');
        const passwordPlace = async () => {
            const { ACCOUNT_SECURITY_SETTINGS } = await import('@/components/settings/account/accountSecuritySettings');
            return `/settings/account/security?setting=${encodeURIComponent(ACCOUNT_SECURITY_SETTINGS.settings.password.anchor)}`;
        };

        async function renderLastCertificate(actions: readonly ReturnType<typeof offer>[], status: 200 | 503 = 200, canTurnEncryptionOn?: boolean) {
            shared.authEntryReply.current = status === 503 ? { status } : { status, body: {
                v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
                actions: [offer('mtls', 'login', 'Company certificate'), offer('mtls', 'connect', 'Company certificate'), ...actions],
            } };
            await renderScreen(<ProviderIdentityItems profile={linkedCertificateProfile} credentials={credentials} applyProfile={() => {}} returnTo="/settings/account"
                canTurnEncryptionOn={canTurnEncryptionOn} />);
            await vi.waitFor(() => expect(row()).toBeDefined());
        }

        /** The choice sheet as the window shows it: its rows and its buttons. */
        async function openChoice() {
            const { Modal } = await import('@/modal');
            const show = vi.mocked(Modal.show);
            show.mockClear();
            await act(async () => { addAnotherWay()?.props.onPress(); });
            expect(show).toHaveBeenCalledTimes(1);
            const config = show.mock.calls[0]![0];
            const Sheet = config.component as React.ComponentType<Record<string, unknown>>;
            const onClose = vi.fn();
            function Window() {
                const [chrome, setChrome] = React.useState<{ footer?: React.ReactNode } | null>(null);
                return <><Sheet {...config.props} onClose={onClose} setChrome={setChrome} />{chrome?.footer}</>;
            }
            return { sheet: await renderTestkitScreen(<Window />), onClose };
        }

        it.each([
            { mail: 'can send the email it needs', actions: passwordWithMail },
            // The Account's email may be confirmed already, so the Home answers for itself there.
            { mail: 'cannot send email now', actions: passwordWithoutMail },
        ])('leads to the password where this Home offers only that and $mail', async ({ actions }) => {
            await renderLastCertificate(actions);
            await vi.waitFor(() => expect(addAnotherWay()).toBeDefined());
            expect(row()?.subtitle).toBe('settingsAccount.certificateConnected\nsettingsAccount.certificateLastLoginMethod');
            // The certificate's subject is never shown: the linked projection carries no identity.
            expect(row()?.detail).toBeUndefined();
            // The menu says why, in the reason's own words.
            expect(certificateMenuAction('disconnect')).toMatchObject({ disabled: true, subtitle: 'settingsAccount.certificateLastLoginMethod' });
            await act(async () => { addAnotherWay()?.props.onPress(); });
            expect(shared.routerPush).toHaveBeenCalledWith(await passwordPlace());
        });

        it('connects the way this Home offers where it offers no password', async () => {
            await renderLastCertificate(workforce);
            await vi.waitFor(() => expect(addAnotherWay()).toBeDefined());
            const { sheet, onClose } = await openChoice();
            expect(sheet.findAllByTestId('another-sign-in-way:email_password')).toHaveLength(0);
            expect(sheet.getTextContent()).toContain('Acme Workforce');
            await sheet.pressByTestIdAsync('another-sign-in-way-continue');
            expect(onClose).toHaveBeenCalled();
            await vi.waitFor(() => expect(shared.openURL).toHaveBeenCalledWith('https://auth.example.test/connect'));
            expect(shared.pendingConnectAtRequest).toMatchObject({ provider: 'workforce', returnTo: '/settings/account' });
            expect(shared.routerPush).not.toHaveBeenCalled();
        });

        it('lets the person choose where this Home offers a password and a provider', async () => {
            await renderLastCertificate([...passwordWithMail, ...workforce]);
            await vi.waitFor(() => expect(addAnotherWay()).toBeDefined());
            const { sheet } = await openChoice();
            await sheet.pressByTestIdAsync('another-sign-in-way:workforce');
            await sheet.pressByTestIdAsync('another-sign-in-way:email_password');
            await sheet.pressByTestIdAsync('another-sign-in-way-continue');
            expect(shared.routerPush).toHaveBeenCalledWith(await passwordPlace());
            expect(shared.openURL).not.toHaveBeenCalled();
        });

        it('says so and leads nowhere where this Home offers nothing else', async () => {
            await renderLastCertificate([], 200, false);
            await vi.waitFor(() => expect(row()?.subtitle)
                .toBe('settingsAccount.certificateConnected\nsettingsAccount.certificateOnlyWayOffered'));
            expect(certificateMenuAction('disconnect')).toMatchObject({ disabled: true, subtitle: 'settingsAccount.certificateOnlyWayOffered' });
            expect(addAnotherWay()).toBeUndefined();
        });

        it('claims nothing about a Home whose other connection does not sign in', async () => {
            await renderLastCertificate([offer('workforce', 'connect', 'Acme Workforce')]);
            await vi.waitFor(() => expect(itemProps().some(item => item.title === 'Acme Workforce')).toBe(true));
            expect(row()?.subtitle).toBe('settingsAccount.certificateConnected\nsettingsAccount.certificateLastLoginMethod');
            expect(addAnotherWay()).toBeUndefined();
        });

        it('claims nothing about this Home while its answer is missing', async () => {
            await renderLastCertificate([], 503);
            await vi.waitFor(() => expect(mountedScreen?.findAllByTestId('settings-account-identity-catalog').length).toBeGreaterThan(0));
            expect(row()?.subtitle).toBe('settingsAccount.certificateConnected\nsettingsAccount.certificateLastLoginMethod');
            expect(addAnotherWay()).toBeUndefined();
        });
    });

    it('links a certificate a Team requires to that Team, and offers no invented way out', async () => {
        shared.authEntryReply.current = { status: 200, body: {
            v: 1, state: 'ready', scope: { kind: 'home' }, actions: [], autoRedirect: null,
        } };
        const management = linkedCertificateProfile.linkedIdentityManagementV1[0];
        await renderScreen(<ProviderIdentityItems profile={{
            ...linkedCertificateProfile,
            linkedIdentityManagementV1: [{ ...management, disconnectReason: 'required_by_team', requiredByTeams: [{ id: 'team-9', name: 'Acme' }] }],
        }} credentials={credentials} applyProfile={() => {}} returnTo="/settings/account" />);
        const teamLink = () => mountedScreen?.root.findAllByProps({ testID: 'settings-account-identity-mtls-team' })
            .find(node => typeof node.props.onPress === 'function');
        await vi.waitFor(() => expect(teamLink()).toBeDefined());
        expect(mountedScreen?.root.findAllByProps({ testID: 'settings-account-identity-mtls-add-another-way' })).toHaveLength(0);
        await act(async () => { teamLink()?.props.onPress(); });
        expect(shared.routerPush).toHaveBeenCalledWith(`/settings/teams/${getActiveServerSnapshot().serverId}/team-9/authentication`);
    });

    it('fails closed when linked-identity management metadata is absent', async () => {
        shared.authEntryReply.current = { status: 200, body: { v: 1, state: 'ready', scope: { kind: 'home' }, actions: [], autoRedirect: null } };

        await renderScreen(
            <ProviderIdentityItems
                profile={{
                    ...profileDefaults,
                    linkedProviders: [{
                        id: 'github', login: 'alice', displayName: 'Alice', avatarUrl: null,
                        profileUrl: null, showOnProfile: true,
                    }],
                }}
                credentials={credentials}
                applyProfile={() => {}}
                returnTo="/settings/account"
            />,
        );

        await vi.waitFor(() => expect(itemProps().some((item) => item.detail === '@alice')).toBe(true));
        const linkedRow = itemProps().find((item) => item.detail === '@alice');
        expect(linkedRow?.onPress).toBeUndefined();
        expect(linkedRow?.rightElement).toBeUndefined();
        expect(itemProps().some((item) => String(item.title).includes('showProviderOnProfile'))).toBe(false);
    });

    it('keeps the released identity controls on a supported Home without managed integrations', async () => {
        // An exact supported older Home: it cannot host a managed identity, so
        // absent management metadata is its normal answer rather than a fact the
        // client failed to classify.
        shared.authEntryReply.current = { status: 404 };

        await renderScreen(
            <ProviderIdentityItems
                profile={{
                    ...profileDefaults,
                    linkedProviders: [{
                        id: 'github', login: 'alice', displayName: 'Alice', avatarUrl: null,
                        profileUrl: null, showOnProfile: true,
                    }],
                }}
                credentials={credentials}
                applyProfile={() => {}}
                returnTo="/settings/account"
            />,
        );

        // The catalog answer settles after the first render, so the row as the
        // user finally sees it is the last one rendered.
        const latestLinkedRow = () => itemProps().find((item) => item.detail === '@alice');
        await vi.waitFor(() => expect(typeof inlineActionProps(latestLinkedRow()?.rightElement)?.onPress).toBe('function'));
        expect(itemProps().some((item) => String(item.title).includes('showProviderOnProfile'))).toBe(true);
    });

    it('renders disconnect and profile publication from independent server permissions', async () => {
        shared.routerPush.mockClear();
        shared.authEntryReply.current = { status: 200, body: { v: 1, state: 'ready', scope: { kind: 'home' }, actions: [], autoRedirect: null } };

        await renderScreen(
            <ProviderIdentityItems
                profile={{
                    ...profileDefaults,
                    linkedProviders: [{
                        id: 'workforce', login: 'alice', displayName: 'Alice', avatarUrl: null,
                        profileUrl: null, showOnProfile: false,
                    }],
                    linkedIdentityManagementV1: [{
                        v: 1,
                        providerId: 'workforce',
                        descriptor: { displayName: 'Acme Workforce', iconHint: 'shield-outline', source: 'managed' },
                        managedBy: { kind: 'team', team: { id: 'team-1', name: 'Acme' } },
                        requiredByTeams: [{ id: 'team-1', name: 'Acme' }],
                        canDisconnect: false,
                        disconnectReason: 'required_by_team',
                        canPublishProfile: true,
                        publishProfileReason: null,
                    }],
                }}
                credentials={credentials}
                applyProfile={() => {}}
                returnTo="/settings/account"
            />,
        );

        await vi.waitFor(() => expect(itemProps().some((item) => item.title === 'Acme Workforce')).toBe(true));
        const linkedRow = itemProps().find((item) => item.title === 'Acme Workforce' && item.detail === '@alice');
        expect(linkedRow?.onPress).toEqual(expect.any(Function));
        expect(linkedRow?.showChevron).toBe(true);
        await act(async () => linkedRow?.onPress?.());
        expect(shared.routerPush).toHaveBeenCalledWith(`/settings/teams/${getActiveServerSnapshot().serverId}/team-1/authentication`);
        expect(linkedRow?.subtitle).toContain('Acme');
        expect(itemProps().some((item) => String(item.title).includes('showProviderOnProfile'))).toBe(true);
    });

    it('discards a stale provider projection after the selected Home changes', async () => {
        let resolveHomeA: ((value: AuthEntryHttpReply) => void) | undefined;
        const homeA = new Promise<AuthEntryHttpReply>((resolve) => { resolveHomeA = resolve; });
        const ready = (id: string, displayName: string): AuthEntryHttpReply => ({
            status: 200,
            body: {
                v: 1,
                state: 'ready',
                scope: { kind: 'home' },
                actions: [{
                    kind: 'authenticate', methodId: id, action: 'connect', mode: 'either', origin: 'home',
                    presentation: { displayName },
                }],
                autoRedirect: null,
            },
        });
        shared.readAuthEntryReply.mockReset();
        shared.readAuthEntryReply.mockImplementationOnce(async () => await homeA);
        shared.readAuthEntryReply.mockResolvedValueOnce(ready('provider-b', 'Provider B'));

        const element = (
            <ProviderIdentityItems
                profile={profileDefaults}
                credentials={credentials}
                applyProfile={() => {}}
                returnTo="/settings/account"
            />
        );
        await renderScreen(element);
        await vi.waitFor(() => expect(shared.readAuthEntryReply).toHaveBeenCalledTimes(1));
        await act(async () => {
            connections.push(await restoreHome('https://home-b.example.test'));
        });
        await vi.waitFor(() => expect(itemProps().some((p) => p.title === 'Provider B')).toBe(true));

        await act(async () => resolveHomeA?.(ready('provider-a', 'Provider A')));
        expect(itemProps().some((p) => p.title === 'Provider A')).toBe(false);
    });

    it('discovers an unlinked deployment OIDC provider from the supported-old-server feature payload', async () => {
        shared.readAuthEntryReply.mockImplementation(async () => shared.authEntryReply.current);
        shared.authEntryReply.current = { status: 404 };
        shared.featuresResponse.current = createRootLayoutFeaturesResponse({
                capabilities: {
                    auth: {
                        providers: {
                            'corporate-oidc': {
                                enabled: true,
                                configured: true,
                                ui: { displayName: 'Corporate SSO', iconHint: 'shield-outline' },
                                restrictions: { usersAllowlist: false, orgsAllowlist: false, orgMatch: 'any' },
                                offboarding: { enabled: false, intervalSeconds: 60, mode: 'per-request-cache', source: 'oidc' },
                            },
                        },
                    },
                },
        });

        await getServerFeaturesSnapshot({ force: true });
        await renderScreen(
            <ProviderIdentityItems
                profile={profileDefaults}
                credentials={credentials}
                applyProfile={() => {}}
                returnTo="/settings/account"
            />,
        );

        await vi.waitFor(() => {
            const row = itemProps().find((p) => p.title === 'Corporate SSO');
            expect(row).toMatchObject({ showChevron: false });
            // Connecting is the row's inline action, not a press on the row.
            expect(inlineActionProps(row?.rightElement)).toMatchObject({ disabled: false });
        });
    });

    it('keeps the canonical first presentation and connect action when later rows share a method', async () => {
        shared.readAuthEntryReply.mockImplementation(async () => shared.authEntryReply.current);
        shared.authEntryReply.current = {
            status: 200,
            body: {
                v: 1,
                state: 'ready',
                scope: { kind: 'home' },
                actions: [
                    {
                        kind: 'authenticate',
                        methodId: 'acme',
                        action: 'connect',
                        mode: 'either',
                        origin: 'home',
                        presentation: { displayName: 'Acme Workforce' },
                    },
                    {
                        kind: 'authenticate',
                        methodId: 'acme',
                        action: 'login',
                        mode: 'keyless',
                        origin: 'home',
                        presentation: { displayName: 'Conflicting later presentation' },
                    },
                ],
                autoRedirect: null,
            },
        };

        await renderScreen(
            <ProviderIdentityItems
                profile={profileDefaults}
                credentials={credentials}
                applyProfile={() => {}}
                returnTo="/settings/account"
            />,
        );

        await vi.waitFor(() => {
            const row = itemProps().find((p) => p.title === 'Acme Workforce');
            expect(row).toMatchObject({ showChevron: false });
            // Connecting is the row's inline action, not a press on the row.
            expect(inlineActionProps(row?.rightElement)).toMatchObject({ disabled: false });
        });
        expect(itemProps().some((p) => p.title === 'Conflicting later presentation')).toBe(false);
    });

    it('keeps a linked provider visible when it is absent from the current catalog', async () => {
        shared.authEntryReply.current = {
            status: 200,
            body: {
                v: 1,
                state: 'ready',
                scope: { kind: 'home' },
                actions: [],
                autoRedirect: null,
            },
        };

        await renderScreen(
            <ProviderIdentityItems
                profile={{
                    ...profileDefaults,
                    linkedProviders: [{
                        id: 'retired-sso',
                        login: 'alice',
                        displayName: 'Alice',
                        avatarUrl: null,
                        profileUrl: null,
                        showOnProfile: false,
                    }],
                }}
                credentials={credentials}
                applyProfile={() => {}}
                returnTo="/settings/account"
            />,
        );

        await vi.waitFor(() => {
            expect(itemProps().find((p) => p.title === 'Retired-sso')).toMatchObject({ detail: '@alice' });
        });
    });

    it('presents provider failures through localized identity copy without exposing raw text', async () => {
        shared.authEntryReply.current = {
            status: 200,
            body: {
                v: 1,
                state: 'ready',
                scope: { kind: 'home' },
                actions: [{
                    kind: 'authenticate',
                    methodId: 'workforce',
                    action: 'connect',
                    mode: 'either',
                    origin: 'home',
                    presentation: { displayName: 'Acme Workforce' },
                }],
                autoRedirect: null,
            },
        };

        const { Modal } = await import('@/modal');
        vi.mocked(Modal.alert).mockReset();

        await renderScreen(
            <ProviderIdentityItems
                profile={profileDefaults}
                credentials={credentials}
                applyProfile={() => {}}
                returnTo="/settings/account"
            />,
        );

        await vi.waitFor(() => {
            expect(inlineActionProps(itemProps().find((item) => item.title === 'Acme Workforce')?.rightElement)?.onPress)
                .toEqual(expect.any(Function));
        });
        const connect = () => {
            const action = inlineActionProps(itemProps()
                .find((item) => item.title === 'Acme Workforce' && typeof inlineActionProps(item.rightElement)?.onPress === 'function')
                ?.rightElement);
            if (!action || typeof action.onPress !== 'function') throw new Error('Acme Workforce connect action was not rendered');
            return action.onPress();
        };

        shared.connectFailure = true;
        // Drive the genuine clock boundary while the real HTTP/OAuth owners
        // exhaust their existing retry policies; do not shorten those policies.
        vi.useFakeTimers();
        await act(async () => {
            const connecting = connect();
            await vi.runAllTimersAsync();
            await connecting;
        });
        expect(Modal.alert).toHaveBeenLastCalledWith(
            'common.error',
            'errors.serverError',
        );
        const presented = vi.mocked(Modal.alert).mock.calls.flat().join('\n');
        expect(presented).not.toContain('Internal Server Error');
        expect(presented).not.toContain('An unexpected error occurred');
        expect(presented).not.toContain('Failed to get Acme Workforce OAuth params');
        expect(await TokenStorage.getPendingExternalConnect()).toBeNull();
        expect(shared.openURL).not.toHaveBeenCalled();
    });

    it('clears pending connect state and blocks unsafe connect URLs', async () => {
        shared.authEntryReply.current = { status: 404 };
        shared.canOpenURL.mockClear();
        shared.openURL.mockClear();

        const { Modal } = await import('@/modal');
        vi.mocked(Modal.alert).mockReset();
        vi.mocked(Modal.confirm).mockReset();
        vi.mocked(Modal.confirm).mockResolvedValue(true);

        await renderScreen(
            <ProviderIdentityItems
                profile={profileDefaults}
                credentials={credentials}
                applyProfile={() => {}}
                returnTo="/settings/account"
            />,
        );

        await vi.waitFor(() => {
            expect(itemProps().find((p) => p.title === 'GitHub' && typeof inlineActionProps(p.rightElement)?.onPress === 'function')).toBeTruthy();
        });
        const connectItem = itemProps().find((p) => p.title === 'GitHub' && typeof inlineActionProps(p.rightElement)?.onPress === 'function');
        if (!connectItem) throw new Error('GitHub connect action was not rendered');
        const connectAction = inlineActionProps(connectItem.rightElement);
        if (!connectAction || typeof connectAction.onPress !== 'function') throw new Error('GitHub connect action has no press handler');
        const onPress = connectAction.onPress;

        await act(async () => {
            await onPress();
        });
        // The row action runs detached from its press, so its terminal alert marks the end of the attempt.
        await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith('common.error', 'settingsProviders.links.failedToOpen'));

        expect(shared.pendingConnectAtRequest).toMatchObject({ provider: 'github', returnTo: '/settings/account' });
        expect(await TokenStorage.getPendingExternalConnect()).toBeNull();
        expect(shared.canOpenURL).not.toHaveBeenCalled();
        expect(shared.openURL).not.toHaveBeenCalled();
    });
});
