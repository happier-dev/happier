import * as React from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// The Account page is one virtualized page list (Devices can hold hundreds of sign-ins). This renderer has no
// viewport to window against, so the list renders every row, header and footer (as voice-history's route test does).
vi.mock('@/components/ui/lists/virtualized', async (importOriginal) => {
  const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
  return { ...await importOriginal<Record<string, unknown>>(),
    VirtualizedList: createCapturingLegendListMock({ renderItems: true }).module.LegendList };
});
import type { IModal } from '@/modal';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { createAccountTokenForTests, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installRealActionExecutorModuleLoader, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import type { McpOAuthConsentState } from '@/auth/routing/useMcpOAuthConsent';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1, ACCOUNT_SIGN_INS_REVOKE_LEGACY_HTTP_PATH_V1, AccountSignInsRevokeInputSchema, type AccountSignIn, type LegacySignInsStatus } from '@happier-dev/protocol/auth/accountSignIns';
import { ACCOUNT_SECURITY_PATH_V1 } from '@happier-dev/protocol/auth/accountSecurity';
import { ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1, AccountErasurePreviewResponseV1Schema } from '@happier-dev/protocol/auth/accountErasureReview';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';

const confirm = vi.hoisted(() => vi.fn<IModal['confirm']>(async () => true));
const prompt = vi.hoisted(() => vi.fn<IModal['prompt']>(async () => 'DELETE'));
const replace = vi.hoisted(() => vi.fn<(path: unknown) => void>());
const alert = vi.hoisted(() => vi.fn<IModal['alert']>());
const alertAsync = vi.hoisted(() => vi.fn<IModal['alertAsync']>(async () => undefined));
const update = vi.hoisted(() => vi.fn<(id: string, props: Record<string, unknown>) => void>());
const reviewAnswers = vi.hoisted(() => [] as boolean[]);
const show = vi.hoisted(() => vi.fn<IModal['show']>(config => {
    const props = config.props as { onAnswer?: (confirmed: boolean) => void } | undefined;
    if (typeof props?.onAnswer === 'function') {
        queueMicrotask(() => props.onAnswer?.(reviewAnswers.shift() ?? true));
        return 'action-review';
    }
    queueMicrotask(() => config.onRequestClose?.());
    return 'custody-recovery';
}));
installTokenStorageWebPlatformMocks();
installApprovalCommonModuleMocks({
    reactNative: async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        useWindowDimensions: () => ({ width: 1440, height: 900, fontScale: 1, scale: 1 }),
    }),
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { confirm, prompt, alert, alertAsync, show, update } }).module,
    router: async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { replace } }).module,
});
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-camera', () => ({
    useCameraPermissions: () => [{ granted: true }, async () => ({ granted: true })],
    CameraView: { isModernBarcodeScannerAvailable: false, onModernBarcodeScanned: () => ({ remove() {} }), launchScanner() {}, async dismissScanner() {} },
}));

// Keep cold graph transformation out of per-case deadlines; these are the real
// production owners and the canonical Metro call-time require bridge.
const browser = await installBrowserRuntimeForTests({ url: 'https://studio-home.test' });
const { readActionFailureDetails } = await import('@/dev/testkit/fixtures/actionFailureDetails');
const restoreExecutor = await installRealActionExecutorModuleLoader();
await import('@/components/approvals/ActionConfirmationReview');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { deriveRecoveryContentKey } = await import('@/auth/storage/tokenStorage');
const { default: AccountScreen } = await import('@/app/(app)/settings/account');
const { McpOAuthConsentSheet } = await import('@/components/auth/mcpOAuth/McpOAuthConsentSheet');
afterAll(restoreExecutor);
afterAll(() => browser.restore());

let homes: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;
let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
const credentials = { token: createAccountTokenForTests('account-a', { currentAccount: true }) };
const accountSecret = new Uint8Array(32).fill(7);
const recoveryKeySignIn = { ...credentials, secret: Buffer.from(accountSecret).toString('base64url') };
// A device paired from another one keeps the Account's content key without the recovery key it comes from.
const pairedSignIn = { ...credentials, encryption: deriveRecoveryContentKey(accountSecret) };

async function mount(waiveDeletion = false, refuseDeletion = false,
    erase?: () => Promise<Response>, retireRoute = false,
    signOut?: () => Promise<Response>, signIns: readonly AccountSignIn[] = [],
    legacySignIns: LegacySignInsStatus = 'none', signedInWith: AuthCredentials = credentials,
    password: { enrolled: boolean; signInEnabled: boolean; unreadable?: boolean } | null = null,
    renderBody?: (scope: Readonly<{ serverId: string; accountId: string }>) => React.ReactNode,
    disabledAction?: 'account.signOut' | 'account.credentials.forgetAll') {
    let remainingSignIns = signIns;
    const other = { key: 'other', serverUrl: 'https://other-home.test', accountId: 'account-other', currentAccount: true };
    const focused = {
        key: 'focused', serverUrl: 'https://studio-home.test', accountId: 'account-a', credentials: signedInWith,
        ...(signedInWith === credentials ? {} : { accountMode: 'e2ee' as const,
            encryptionCurrentness: () => createLegacyAccountEncryptionCurrentnessFixture({ secret: accountSecret }) }),
        ...(waiveDeletion || disabledAction ? { settings: { actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
            ...(waiveDeletion ? { approvalWaivedSurfaces: { 'account.delete': ['ui'] } } : {}),
            ...(disabledAction ? { actions: { [disabledAction]: { enabled: false } } } : {}),
        }) } } : {}),
    };
    homes = await serveAccountHomes({ homes: renderBody ? [focused, other] : [other, focused], route: request => {
        if (request.path === ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1) return Response.json(AccountErasurePreviewResponseV1Schema.parse({
            sharedEnvironments: [], managedResources: [], erasureBlocked: false,
        }));
        if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse(password ? {
            capabilities: { auth: { methods: [{ id: 'email_password', actions: [{ id: 'login', enabled: password.signInEnabled, mode: 'either' }] }] } },
        } : undefined));
        if (password?.unreadable && request.path === ACCOUNT_SECURITY_PATH_V1) return Response.json({ error: 'unavailable' }, { status: 503 });
        if (password && request.path === ACCOUNT_SECURITY_PATH_V1) return Response.json({ v: 1, encryptionMode: 'e2ee', nativeEmail: 'person@example.test',
            password: password.enrolled ? { status: 'enrolled', revision: 5 } : { status: 'not_enrolled', revision: null } });
        if (request.path === ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1) return Response.json({ signIns: remainingSignIns, legacySignIns });
        if (request.path === ACCOUNT_SIGN_INS_REVOKE_LEGACY_HTTP_PATH_V1) {
            legacySignIns = 'none';
            return Response.json({ status: 'signed_out' });
        }
        if (request.path === ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1) {
            const { signInId } = AccountSignInsRevokeInputSchema.parse(request.body);
            remainingSignIns = remainingSignIns.filter(row => row.current || row.id !== signInId);
            return Response.json({ status: 'signed_out' });
        }
        if (request.path === ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1) return signOut ? signOut() : Response.json({ status: 'signed_out' });
        if (request.path === '/v1/auth/account/delete') return erase ? erase() : refuseDeletion
            ? Response.json({ error: 'account_erasure_upload_pending' }, { status: 409 })
            : Response.json({ status: 'deleted', unconfirmedExternalSteps: [] });
        return undefined;
    } });
    const { storage } = await import('@/sync/domains/state/storage');
    const scope = { serverId: homes.homes.focused!.id, accountId: 'account-a' };
    const activeScope = renderBody ? { serverId: homes.homes.other!.id, accountId: 'account-other' } : scope;
    storage.getState().activateProfileScope(activeScope);
    await storage.getState().activateSettingsScope(activeScope);
    let leaveAccountRoute = () => {};
    function AccountRoute() {
        const [visible, setVisible] = React.useState(true);
        leaveAccountRoute = () => setVisible(false);
        return visible ? <AccountScreen /> : null;
    }
    const initialCredentials = renderBody ? await storedCredential('other') : signedInWith;
    screen = await renderScreen(<AuthProvider initialCredentials={initialCredentials}>
        {renderBody?.(scope) ?? (retireRoute ? <AccountRoute /> : <AccountScreen />)}
    </AuthProvider>);
    if (retireRoute) replace.mockImplementation(() => leaveAccountRoute());
    return { screen, homes };
}

async function storedCredential(key: 'focused' | 'other') {
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const home = homes!.homes[key]!;
    return TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
}

async function waitForDeletionSettlement() {
    // Item's host press handler starts the async action without returning it.
    await waitForHomeGovernance(() => expect(screen?.findAllByTestId('settings-account-delete')
        .some(node => node.props.loading === true)).toBe(false));
}

describe('Settings → Account logout redirect', () => {
    beforeEach(async () => {
        browser.activate();
        browser.storage.clear();
        confirm.mockReset().mockResolvedValue(true);
        alert.mockClear();
        prompt.mockReset().mockResolvedValue('DELETE');
        replace.mockReset();
        alertAsync.mockClear();
        show.mockClear();
        update.mockReset();
        reviewAnswers.length = 0;
        const { Modal } = await import('@/modal');
        if (!Object.is(Modal.confirm, confirm)) vi.mocked(Modal.confirm).mockImplementation(confirm);
        if (Modal.prompt !== prompt) vi.mocked(Modal.prompt).mockImplementation(prompt);
        if (Modal.alertAsync !== alertAsync) vi.mocked(Modal.alertAsync).mockImplementation(alertAsync);
        if (Modal.show !== show) vi.mocked(Modal.show).mockImplementation(show);
        if (Modal.update !== update) vi.mocked(Modal.update).mockImplementation(update);
    });
    afterEach(async () => {
        await screen?.unmount(); screen = undefined;
        await homes?.dispose(); homes = undefined;
        vi.restoreAllMocks();
    });

    it('shows the current sign-in first and signs out just the device confirmed by the person', async () => {
        const signIns = [
            { id: 'here', kind: 'account', method: 'email_password', label: 'My browser', createdAt: 1_700_000_000_000, lastSeenAt: null, machineId: null, current: true },
            { id: 'phone', kind: 'account', method: 'qr', label: 'My phone', createdAt: 1_700_000_000_000, lastSeenAt: 1_700_000_000_001, machineId: null, current: false },
        ] satisfies AccountSignIn[];
        const { screen, homes } = await mount(false, false, undefined, false, undefined, signIns);
        const paintedRows = () => Array.from(new Set(screen.findAll(node =>
            typeof node.type === 'string' && typeof node.props.testID === 'string'
            && node.props.testID.startsWith('settings-account-device:')).map(node => node.props.testID)));
        await waitForHomeGovernance(() => expect(paintedRows()).toEqual(['settings-account-device:here', 'settings-account-device:phone']));

        confirm.mockResolvedValueOnce(false);
        await screen.pressByTestIdAsync('settings-account-device-action:phone');
        const revocations = () => homes.requests.filter(request => request.path === ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1);
        expect(revocations()).toHaveLength(0);
        await screen.pressByTestIdAsync('settings-account-device-action:phone');
        await waitForHomeGovernance(() => expect(paintedRows()).toEqual(['settings-account-device:here']));
        expect(revocations()).toEqual([expect.objectContaining({
            home: 'focused', accountId: 'account-a', method: 'POST', body: { signInId: 'phone' },
        })]);
        expect(await storedCredential('focused')).toEqual(credentials);
    });

    it('signs out older devices only after confirmation and keeps the current device active', async () => {
        const current = { id: 'here', kind: 'account', method: 'email_password', label: 'My browser',
            createdAt: 1_700_000_000_000, lastSeenAt: null, machineId: null, current: true } satisfies AccountSignIn;
        const { screen, homes } = await mount(false, false, undefined, false, undefined, [current], 'possible');
        const button = 'settings-account-legacy-sign-out';
        const group = 'settings-account-legacy-sign-ins';
        const revocations = () => homes.requests.filter(request => request.path === ACCOUNT_SIGN_INS_REVOKE_LEGACY_HTTP_PATH_V1);
        await waitForHomeGovernance(() => expect(screen.findAllByTestId(group).length).toBeGreaterThan(0));
        confirm.mockResolvedValueOnce(false);
        await screen.pressByTestIdAsync(button);
        expect(revocations()).toHaveLength(0);

        await screen.pressByTestIdAsync(button);
        await waitForHomeGovernance(() => expect(screen.findAllByTestId(group)).toHaveLength(0));
        expect(revocations()).toEqual([expect.objectContaining({
            home: 'focused', accountId: 'account-a', method: 'POST', body: {},
        })]);
        expect(screen.findAllByTestId('settings-account-device:here').length).toBeGreaterThan(0);
        expect(await storedCredential('focused')).toEqual(credentials);
    });

    it('reviews the consent Home’s recovery key and signs out only that Home while another is active', async () => {
        const state: McpOAuthConsentState = {
            kind: 'review',
            info: {
                clientName: 'Test assistant', nameOrigin: 'app',
                returnsTo: { host: 'localhost:33418', loopback: true },
                resource: 'https://studio-home.test/mcp', expiresAt: '2026-12-29T14:00:00.000Z',
                tokenLifetimeDays: 30,
            },
            submitting: false, submit: async () => {}, readProfileEligibility: async () => null,
        };
        const { screen, homes } = await mount(false, false, undefined, false, undefined, [], 'none',
            recoveryKeySignIn, null, accountScope => {
                const props = { state, accountScope };
                return <McpOAuthConsentSheet {...props} />;
            });
        const { getActiveServerId } = await import('@/sync/domains/server/serverProfiles');
        expect(getActiveServerId()).toBe(homes.homes.other!.id);
        const button = 'mcp-oauth-consent-not-you';
        const logoutRequests = () => homes.requests.filter(request => request.path === ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1);
        confirm.mockResolvedValue(false);
        reviewAnswers.push(false);
        await screen.pressByTestIdAsync(button);
        await waitForHomeGovernance(() => {
            expect(alert).not.toHaveBeenCalled();
            expect(show).toHaveBeenCalledWith(expect.objectContaining({
                props: expect.objectContaining({ actionId: 'account.signOut' }),
                chrome: expect.objectContaining({ subtitle: expect.stringContaining('settingsAccount.deviceSignIns.logoutRemovesRecoveryKey') }),
            }));
        });
        expect(logoutRequests()).toHaveLength(0);
        expect(Boolean(await storedCredential('focused'))).toBe(true);
        expect(Boolean(await storedCredential('other'))).toBe(true);

        reviewAnswers.push(true);
        await screen.pressByTestIdAsync(button);
        await waitForHomeGovernance(async () => {
            expect(alert).not.toHaveBeenCalled();
            expect(Boolean(await storedCredential('focused'))).toBe(false);
        });
        expect(Boolean(await storedCredential('other'))).toBe(true);
        await waitForHomeGovernance(() => expect(logoutRequests().map(request => request.home)).toEqual(['focused']));
        expect(show.mock.calls.filter(([config]) => (config.props as { actionId?: string })?.actionId === 'account.signOut')).toHaveLength(2);
        expect(confirm).not.toHaveBeenCalled();
        expect(replace).not.toHaveBeenCalled();
    });

    it.each([
        { button: 'settings-account-logout', actionId: 'account.signOut' as const },
        { button: 'settings-account-forget-all-credentials', actionId: 'account.credentials.forgetAll' as const },
    ])('presents the disabled $actionId refusal and retains both Accounts', async ({ button, actionId }) => {
        const { screen } = await mount(false, false, undefined, false, undefined, [], 'none',
            credentials, null, undefined, actionId);
        const other = await storedCredential('other');

        await screen.pressByTestIdAsync(button);

        await waitForHomeGovernance(() => expect(alert).toHaveBeenCalledOnce());
        expect(await storedCredential('focused')).toEqual(credentials);
        expect(await storedCredential('other')).toEqual(other);
    });

    it.each(['settings-account-logout', 'settings-account-device-action:here'])(
        'reviews current-device sign-out from %s, clears this device, then revokes at the original Home', async button => {
            const current = { id: 'here', kind: 'account', method: 'email_password', label: 'My browser',
                createdAt: 1_700_000_000_000, lastSeenAt: null, machineId: null, current: true } satisfies AccountSignIn;
            const credentialsAtRevocation: unknown[] = [];
            const { screen, homes } = await mount(false, false, undefined, false, async () => {
                credentialsAtRevocation.push(await storedCredential('focused'));
                return Response.json({ status: 'signed_out' });
            }, [current]);
            await waitForHomeGovernance(() => expect(screen.findAllByTestId(button).length).toBeGreaterThan(0));
            reviewAnswers.push(false);
            await screen.pressByTestIdAsync(button);
            await waitForHomeGovernance(() => expect(show).toHaveBeenCalledWith(expect.objectContaining({
                props: expect.objectContaining({ actionId: 'account.signOut' }),
                chrome: expect.objectContaining({ subtitle: 'settingsAccount.deviceSignIns.logoutConsequence' }),
            })));
            expect(homes.requests.filter(request => request.path === ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1)).toHaveLength(0);
            expect(await storedCredential('focused')).toEqual(credentials);

            await screen.pressByTestIdAsync(button);
            await waitForHomeGovernance(async () => expect(await storedCredential('focused')).toBeNull());
            // This device signs out first; the Home is told afterwards.
            await waitForHomeGovernance(() => expect(credentialsAtRevocation).toEqual([null]));
            expect(await storedCredential('other')).not.toBeNull();
            expect(alertAsync).not.toHaveBeenCalled();
        });

    it.each([
        { signIn: 'its recovery key', signedInWith: recoveryKeySignIn, keyLoss: 'settingsAccount.deviceSignIns.logoutRemovesRecoveryKey' },
        { signIn: 'a paired device key', signedInWith: pairedSignIn, keyLoss: 'settingsAccount.deviceSignIns.logoutRemovesDeviceKey' },
        { signIn: 'no Account key', signedInWith: credentials, keyLoss: null },
    ])('says that leaving removes the key when this device holds $signIn, for this Home and for all', async ({ signedInWith, keyLoss }) => {
        const { screen } = await mount(false, false, undefined, false, undefined, [], 'none', signedInWith);
        for (const [button, actionId] of [['settings-account-logout', 'account.signOut'],
            ['settings-account-forget-all-credentials', 'account.credentials.forgetAll']] as const) {
            show.mockClear();
            reviewAnswers.push(false);
            await screen.pressByTestIdAsync(button);
            await waitForHomeGovernance(() => expect(show).toHaveBeenCalledWith(expect.objectContaining({
                props: expect.objectContaining({ actionId }) })));
            const said = String((show.mock.lastCall![0] as { chrome?: { subtitle?: unknown } }).chrome?.subtitle ?? '');
            expect(said.match(/settingsAccount\.deviceSignIns\.logoutRemoves\w+/g), actionId).toEqual(keyLoss ? [keyLoss] : null);
            expect(said).toContain(actionId === 'account.signOut'
                ? 'settingsAccount.deviceSignIns.logoutConsequence' : 'settingsAccount.forgetAllCredentialsSubtitle');
        }
        expect(await storedCredential('focused')).toEqual(signedInWith);
    });

    it.each([
        { password: { enrolled: true, signInEnabled: true }, keyLoss: 'settingsAccount.deviceSignIns.logoutRemovesDeviceKeyPassword' },
        { password: { enrolled: false, signInEnabled: true }, keyLoss: 'settingsAccount.deviceSignIns.logoutRemovesDeviceKey' },
        { password: { enrolled: true, signInEnabled: false }, keyLoss: 'settingsAccount.deviceSignIns.logoutRemovesDeviceKey' },
    ])('names the password as a way back only when it opens the key on this Home (%j)', async ({ password, keyLoss }) => {
        const { getLastKnownAccountSecurityProjection, accountSecurityProjectionScopeKey } = await import('@/components/settings/account/accountSecurityProjectionStore');
        const { getCachedServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { screen, homes } = await mount(false, false, undefined, false, undefined, [], 'none', pairedSignIn, password);
        const serverId = homes.homes.focused!.id;
        await waitForHomeGovernance(() => expect(getLastKnownAccountSecurityProjection(accountSecurityProjectionScopeKey(serverId, 'account-a'))).not.toBeNull());
        await waitForHomeGovernance(() => expect(getCachedServerFeaturesSnapshot({ serverId })?.status).toBe('ready'));
        const said = async (button: string, actionId: string) => {
            show.mockClear();
            reviewAnswers.push(false);
            await screen.pressByTestIdAsync(button);
            await waitForHomeGovernance(() => expect(show).toHaveBeenCalledWith(expect.objectContaining({
                props: expect.objectContaining({ actionId }) })));
            return String((show.mock.lastCall![0] as { chrome?: { subtitle?: unknown } }).chrome?.subtitle ?? '')
                .match(/settingsAccount\.deviceSignIns\.logoutRemoves\w+/g);
        };
        expect(await said('settings-account-logout', 'account.signOut')).toEqual([keyLoss]);
        // Leaving every Home names no password: it is one Home's own way back.
        expect(await said('settings-account-forget-all-credentials', 'account.credentials.forgetAll'))
            .toEqual(['settingsAccount.deviceSignIns.logoutRemovesDeviceKey']);
    });

    it('stops naming the password as a way back once the Account changed and could not be read again', async () => {
        const { getLastKnownAccountSecurityProjection, accountSecurityProjectionScopeKey } = await import('@/components/settings/account/accountSecurityProjectionStore');
        const { getCachedServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const password = { enrolled: true, signInEnabled: true, unreadable: false };
        const { screen, homes } = await mount(false, false, undefined, false, undefined, [], 'none', pairedSignIn, password);
        const serverId = homes.homes.focused!.id;
        await waitForHomeGovernance(() => expect(getLastKnownAccountSecurityProjection(accountSecurityProjectionScopeKey(serverId, 'account-a'))).not.toBeNull());
        await waitForHomeGovernance(() => expect(getCachedServerFeaturesSnapshot({ serverId })?.status).toBe('ready'));
        password.unreadable = true;
        const reads = () => homes.requests.filter(request => request.path === ACCOUNT_SECURITY_PATH_V1).length;
        const before = reads();
        await React.act(async () => publishHomeAccountChange(serverId, ['self'], { changeKinds: ['account'] }));
        await waitForHomeGovernance(() => expect(reads()).toBeGreaterThan(before));

        show.mockClear();
        reviewAnswers.push(false);
        await screen.pressByTestIdAsync('settings-account-logout');
        await waitForHomeGovernance(() => expect(show).toHaveBeenCalledWith(expect.objectContaining({
            props: expect.objectContaining({ actionId: 'account.signOut' }) })));
        const said = String((show.mock.lastCall![0] as { chrome?: { subtitle?: unknown } }).chrome?.subtitle ?? '');
        expect(said.match(/settingsAccount\.deviceSignIns\.logoutRemoves\w+/g)).toEqual(['settingsAccount.deviceSignIns.logoutRemovesDeviceKey']);
    });

    it('completes local logout while reporting an unconfirmed Home sign-out', async () => {
        const { screen } = await mount(false, false, undefined, false, async () => new Response(null, { status: 503 }));
        await screen.pressByTestIdAsync('settings-account-logout');
        await waitForHomeGovernance(() => expect(alertAsync).toHaveBeenCalled());
        expect(await storedCredential('focused')).toBeNull();
        expect(await storedCredential('other')).not.toBeNull();
    });

    it('replaces the app root before removing the focused credential with a phone workspace mounted', async () => {
        const { resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
        const { registerMountedWorkspaceAction } = await import('@/components/appShell/workspace/workspaceActionRuntime');
        const { createWorkspaceActionAdapter } = await import('@/components/appShell/workspace/workspaceActions');
        const { createWorkspaceNavigationAdapter } = await import('@/components/appShell/workspace/workspaceNavigationAdapter');
        const { resolvePhoneWorkspaceTabHref } = await import('@/components/appShell/workspace/workspacePhoneProjection');
        const { createWorkspaceEmptyTab, createWorkspaceState, reduceWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
        const current = { id: 'here', kind: 'account', method: 'email_password', label: 'My phone',
            createdAt: 1_700_000_000_000, lastSeenAt: null, machineId: null, current: true } satisfies AccountSignIn;
        const { screen } = await mount(false, false, undefined, false, undefined, [current]);
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: true, workflows: false, friends: false,
        } });
        let state = createWorkspaceState(createWorkspaceEmptyTab('initial'));
        const getState = () => state;
        const createId = () => 'next';
        const navigation = createWorkspaceNavigationAdapter({
            getState, getCatalog: () => catalog, createId,
            dispatch: action => { state = reduceWorkspaceState(state, action); },
            transport: { commit: href => replace(href) }, onChange: () => {},
            resolveOpenHref: href => resolvePhoneWorkspaceTabHref(catalog, href),
        });
        const execute = createWorkspaceActionAdapter({ getState, navigation, readCanvas: () => null, createId, phone: true });
        const unregister = registerMountedWorkspaceAction(async request => await execute(request.actionId, request.input, request.context));
        const beforeRemoval = createDeferred<unknown>();
        replace.mockImplementation(() => {
            void storedCredential('focused').then(beforeRemoval.resolve);
        });
        try {
            const signOut = 'settings-account-device-action:here';
            await waitForHomeGovernance(() => expect(screen.findAllByTestId(signOut).length).toBeGreaterThan(0));
            await screen.pressByTestIdAsync(signOut);
            await waitForHomeGovernance(() => expect(replace).toHaveBeenCalledWith('/'));
            expect(await beforeRemoval.promise).toEqual(credentials);
            await waitForHomeGovernance(async () => expect(await storedCredential('focused')).toBeNull());
            expect(await storedCredential('other')).not.toBeNull();
        } finally {
            unregister();
        }
    });

    it('offers a separately confirmed action that forgets every local credential', async () => {
        const { screen } = await mount();
        await screen.pressByTestIdAsync('settings-account-forget-all-credentials');
        await waitForHomeGovernance(() => expect(show).toHaveBeenCalledWith(expect.objectContaining({
            props: expect.objectContaining({ actionId: 'account.credentials.forgetAll' }),
        })));
        await waitForHomeGovernance(async () => expect(await storedCredential('focused')).toBeNull());
        expect(await storedCredential('other')).toBeNull();
        expect(replace).toHaveBeenCalledWith('/');
    });

    it('does not route when custody blocks logout for recovery', async () => {
        const { screen, homes } = await mount();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const home = homes.homes.focused!;
        await expect(TokenStorage.setPendingExternalAuth({ provider: 'github', proof: 'proof', secret: 'secret',
            serverId: home.id, serverUrl: home.serverUrl, accountEncryptionFirstKey: {
                accountId: 'account-a', requestDigest: `aemrb1_${'A'.repeat(43)}`, requestJson: '{}', pending: 'pending',
                createdAt: Date.now(), expiresAt: Date.now() + 60_000, migrationSubmissionAttempted: true,
            },
        })).resolves.toBe(true);
        try {
            await screen.pressByTestIdAsync('settings-account-logout');
            await waitForHomeGovernance(() => expect(show).toHaveBeenCalledTimes(2));
            expect(replace).not.toHaveBeenCalled();
            expect(await storedCredential('focused')).toEqual(credentials);
            expect((await import('@/auth/context/currentAuth')).getCurrentAuth()?.isAuthenticated).toBe(true);
        } finally { await TokenStorage.clearPendingExternalAuth(); }
    });

    it('requires typed confirmation before deletion and canonical logout cleanup', async () => {
        const { screen, homes } = await mount();
        reviewAnswers.push(false);
        await screen.pressByTestIdAsync('settings-account-delete');
        await waitForHomeGovernance(() => expect(show).toHaveBeenCalledTimes(1));
        await waitForDeletionSettlement();
        expect(homes.requests.filter(request => request.path === '/v1/auth/account/delete')).toHaveLength(0);
        expect(await storedCredential('focused')).toEqual(credentials);
        await screen.pressByTestIdAsync('settings-account-delete');
        await waitForDeletionSettlement();
        expect(show).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({
            actionId: 'account.delete',
            typedConfirmation: expect.objectContaining({ text: 'DELETE', placeholder: 'DELETE' }),
        }) }));
        expect(prompt).not.toHaveBeenCalled();
        expect(confirm).not.toHaveBeenCalled();
        expect(homes.requests.filter(request => request.path === '/v1/auth/account/delete')).toHaveLength(1);
        expect(await storedCredential('focused')).toBeNull();
        expect(await storedCredential('other')).not.toBeNull();
        expect(replace).toHaveBeenCalledWith('/');
    });

    it('honors waived Account deletion without a caller confirmation', async () => {
        const { screen, homes } = await mount(true);
        await screen.pressByTestIdAsync('settings-account-delete');
        await waitForDeletionSettlement();
        expect(prompt).not.toHaveBeenCalled();
        expect(confirm).not.toHaveBeenCalled();
        expect(homes.requests.filter(request => request.path === '/v1/auth/account/delete')).toHaveLength(1);
        expect(await storedCredential('focused')).toBeNull();
    });

    it('keeps credentials and discloses the Request ID for a confirmed erasure refusal', async () => {
        const { screen } = await mount(true, true);
        const { Modal } = await import('@/modal');
        const alert = vi.mocked(Modal.alert);
        alert.mockClear();
        await screen.pressByTestIdAsync('settings-account-delete');
        await waitForDeletionSettlement();
        expect(await storedCredential('focused')).toEqual(credentials);
        expect(replace).not.toHaveBeenCalled();
        expect(alert).toHaveBeenCalledWith('homeGovernance.changeFailedTitle', 'homeGovernance.errorErasureUploadPending',
            expect.arrayContaining([expect.objectContaining({ text: 'approvals.technicalDetails' })]));
        const buttons = alert.mock.calls[0]?.[2];
        buttons?.find(button => button.text === 'approvals.technicalDetails')?.onPress?.();
        const details = alert.mock.calls.at(-1)?.[1];
        expect(readActionFailureDetails((details))).toMatchObject({ code: 'account_erasure_upload_pending', requestId: expect.any(String) });
    });

    it('retries acknowledged local cleanup without deleting the Account twice', async () => {
        const { screen, homes } = await mount();
        replace.mockImplementationOnce(() => { throw new Error('Navigation unavailable'); });
        update.mockImplementationOnce((_id, props) => {
            const action = props.action as { label: string; onPress(): void };
            expect(action.label).toBe('common.retry');
            action.onPress();
        });
        await screen.pressByTestIdAsync('settings-account-delete');
        await waitForHomeGovernance(() => expect(update).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
            kind: 'warning', reason: 'settingsAccount.deleteAccountCleanupFailed',
            action: expect.objectContaining({ label: 'common.retry' }),
        })));
        await waitForDeletionSettlement();
        expect(homes.requests.filter(request => request.path === '/v1/auth/account/delete')).toHaveLength(1);
        expect(await storedCredential('focused')).toBeNull();
        expect(await storedCredential('other')).not.toBeNull();
    });

    it('keeps the person signed in until the Home confirms deletion, including a refused response', async () => {
        const answer = createDeferred<Response>();
        const { screen, homes } = await mount(true, false, () => answer.promise);
        const pending = screen.pressByTestIdAsync('settings-account-delete');
        try {
            await waitForHomeGovernance(() => expect(homes.requests.some(request => request.path === '/v1/auth/account/delete')).toBe(true));
            expect(await storedCredential('focused')).toEqual(credentials);
            expect((await import('@/auth/context/currentAuth')).getCurrentAuth()?.isAuthenticated).toBe(true);
            expect(replace).not.toHaveBeenCalled();
            answer.resolve(Response.json({ error: 'team_owner_transfer_required' }, { status: 409 }));
            await pending;
            await waitForDeletionSettlement();
            expect(await storedCredential('focused')).toEqual(credentials);
            expect(replace).not.toHaveBeenCalled();
            const alert = vi.mocked((await import('@/modal')).Modal.alert);
            await waitForHomeGovernance(() => expect(alert).toHaveBeenCalledWith(
                'homeGovernance.changeFailedTitle', 'homeGovernance.errorTeamOwnerTransferRequired', expect.any(Array)));
        } finally {
            answer.resolve(Response.json({ error: 'team_owner_transfer_required' }, { status: 409 }));
            await pending;
        }
    });

    it('explains an unconfirmed deletion without discarding the local sign-in', async () => {
        const { screen } = await mount(true, false, async () => { throw new TypeError('fetch failed'); });
        const alert = vi.mocked((await import('@/modal')).Modal.alert);
        alert.mockClear();
        await screen.pressByTestIdAsync('settings-account-delete');
        await waitForDeletionSettlement();
        expect(await storedCredential('focused')).toEqual(credentials);
        expect(replace).not.toHaveBeenCalled();
        // add8b2218d1 routes the owner's failure through the canonical presenter.
        expect(alert).toHaveBeenCalledWith('settingsAccount.deleteAccountFailedTitle',
            'fetch failed', expect.arrayContaining([expect.objectContaining({ text: 'approvals.technicalDetails' })]));
        expect(update).not.toHaveBeenCalled();
    });

    it('does not publish a deletion result to a retired Account after remote sign-out loses the reply', async () => {
        const { screen } = await mount(true, false, async () => {
            const auth = (await import('@/auth/context/currentAuth')).getCurrentAuth();
            if (!auth) throw new Error('Expected real authenticated Account');
            await auth.logout();
            throw new TypeError('Deletion reply lost after remote revocation');
        });
        const alert = vi.mocked((await import('@/modal')).Modal.alert);
        alert.mockClear();
        await screen.pressByTestIdAsync('settings-account-delete');
        await waitForDeletionSettlement();
        expect(await storedCredential('focused')).toBeNull();
        expect(await storedCredential('other')).not.toBeNull();
        // 052f77954b12 suppresses Account-scoped notices after this execution retires.
        // A lost reply must never become a completion notice on the next Account.
        expect(alert).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
    });

    it('does not show a failure after confirmed deletion retires the Account route', async () => {
        const { screen } = await mount(true, false, undefined, true);
        const alert = vi.mocked((await import('@/modal')).Modal.alert);
        alert.mockClear();
        await screen.pressByTestIdAsync('settings-account-delete');
        await waitForHomeGovernance(async () => expect(await storedCredential('focused')).toBeNull());
        expect(replace).toHaveBeenCalledWith('/');
        // add8b2218d1 added completion feedback, retained through Auth teardown.
        await waitForHomeGovernance(() => expect(update).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
            kind: 'success', action: expect.objectContaining({ label: 'common.ok' }),
        })));
        expect(alert).not.toHaveBeenCalled();
    });

    it('does not show a failure after confirmed retirement with deletion pending', async () => {
        const { screen } = await mount(true, false, async () => Response.json({ status: 'disabled_pending_completion' }), true);
        const alert = vi.mocked((await import('@/modal')).Modal.alert);
        alert.mockClear();
        await screen.pressByTestIdAsync('settings-account-delete');
        await waitForHomeGovernance(() => expect(update).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
            kind: 'warning', reason: 'settingsAccount.deleteAccountFinishing', action: expect.objectContaining({ label: 'common.ok' }),
        })));
        expect(await storedCredential('focused')).toBeNull();
        expect(await storedCredential('other')).not.toBeNull();
        expect(replace).toHaveBeenCalledWith('/');
        expect(alertAsync).not.toHaveBeenCalled();
        expect(alert).not.toHaveBeenCalled();
    });

    it('keeps pending deletion distinct while retrying only this device’s sign-out', async () => {
        const { screen, homes } = await mount(true, false, async () => Response.json({ status: 'disabled_pending_completion' }));
        replace.mockImplementationOnce(() => { throw new Error('Navigation unavailable'); });
        update.mockImplementationOnce((_id, props) => {
            const action = props.action as { label: string; onPress(): void };
            expect(action.label).toBe('common.retry');
            action.onPress();
        });
        await screen.pressByTestIdAsync('settings-account-delete');
        await waitForDeletionSettlement();
        expect(update).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
            kind: 'warning', reason: 'settingsAccount.deleteAccountFinishingCleanupFailed',
            action: expect.objectContaining({ label: 'common.retry' }),
        }));
        expect(update).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
            kind: 'warning', reason: 'settingsAccount.deleteAccountFinishing', action: expect.objectContaining({ label: 'common.ok' }),
        }));
        expect(homes.requests.filter(request => request.path === '/v1/auth/account/delete')).toHaveLength(1);
        expect(await storedCredential('focused')).toBeNull();
        expect(await storedCredential('other')).not.toBeNull();
    });
});
