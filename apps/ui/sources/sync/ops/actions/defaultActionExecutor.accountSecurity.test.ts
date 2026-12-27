import { installPasswordKdfWorkerBoundary } from '@/dev/testkit/mocks/passwordKdfWorker';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFrontDoorActionExecute } from './frontDoorRuntimeActionExecutor';
import React from 'react';
import { act } from 'react-test-renderer';
import {
    ActionsSettingsV1Schema} from '@happier-dev/protocol/actions/actionSettings';
import { admitAccountWritePolicy,
    openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext} from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED } from '@happier-dev/sync-client';
import {
    PASSWORD_ENVELOPE_WRITER_PROFILE_V1,
    encodePasswordCredentialFieldV1,
    type PlainAccountPasswordCredentialV1} from '@happier-dev/protocol/auth/accountPasswordCredential';
import {
    ACCOUNT_PASSWORD_CHANGE_PATH_V1,
    type AccountSecurityGetResponseV1,
} from '@happier-dev/protocol/auth/accountSecurity';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';

import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { setCurrentAuth } from '@/auth/context/currentAuth';
import { TokenStorage, withAccountE2eeCustody } from '@/auth/storage/tokenStorage';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { encodeBase64 } from '@/encryption/base64';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import {
    adoptHomeProfile,
    reconcileServerProfileHomeConnectionDescriptor,
    removeServerProfile,
    resolveServerProfileScopeIdForIdentifier,
    setServerProfileIdentityForUrl,
} from '@/sync/domains/server/serverProfiles';
import { getStorage } from '@/sync/domains/state/storage';
import { resetRuntimeFetch, setRuntimeFetch, type RuntimeFetch } from '@/utils/system/runtimeFetch';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { getAutomationSettings } from '@/sync/api/automations/apiAutomations';

import { createDefaultActionExecutor } from './defaultActionExecutor';
import { captureLazyActionAccountContext } from './actionAccountContext';
import { createAccountSecurityActionClient } from '@/components/settings/account/accountSecurityActionClient';
import { describeEmailPasswordFailure } from '@/components/account/auth/emailPassword/emailPasswordFormModel';
import { AuthProvider, getCurrentAuth } from '@/auth/context/AuthContext';
import { AccountEmailPasswordSection } from '@/components/settings/account/AccountEmailPasswordSection';
import { AccountDevicesSection } from '@/components/settings/account/AccountDevicesSection';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { resetAccountSecurityProjectionStoreForTests } from '@/components/settings/account/accountSecurityProjectionStore';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { nativePasswordTranslations } from '@/text/translations/nativePasswordTranslations';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { disposeIrohHomeTunnelRuntime, getIrohHomeTunnelRuntime } from '@/sync/runtime/nativeIrohTunnels/runtime';
import { t } from '@/text';

vi.mock('socket.io-client', async importOriginal => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// Desktop's native vault is read through the SDK on every admission. Mobile's
// credential cache would otherwise bypass the held/faulting OS reads below.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
installDisconnectedServerSocketBoundary();
const initialState = getStorage().getState();
const tokenWithPayload = (payload: object) => `e30.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`;
const enrolledSecuritySummary = {
    v: 1, encryptionMode: 'plain', nativeEmail: 'person@example.test',
    password: {
        status: 'enrolled', revision: 4,
        kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: 'AAAAAAAAAAAAAAAAAAAAAA' },
    },
} satisfies AccountSecurityGetResponseV1;

describe('default Account Security Action transport', () => {
    let serverId: string;
    let securityResponseOverride: Promise<Response> | null;
    let screen: Awaited<ReturnType<typeof renderScreen>> | null = null;
    let previousAuth: ReturnType<typeof getCurrentAuth>;
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    let securityRequest: RuntimeFetch;
    let authorityCredentialWrite: Awaited<ReturnType<typeof TokenStorage.setCredentialsForServerUrlWithRollback>> = null;
    let baseCredentialWrite: Awaited<ReturnType<typeof TokenStorage.setCredentialsForServerUrlWithRollback>> = null;
    let webLocks: ReturnType<typeof installWebLockManagerMock>;
    let restoreDesktopBridge: () => void;
    let credentialReadGate: (() => Promise<void>) | null = null;
    let releaseCredentialRead: (() => void) | null = null;
    const requests: Array<{ path: string; method: string; body: unknown }> = [];

    beforeEach(async () => {
        installPasswordKdfWorkerBoundary();
        webLocks = installWebLockManagerMock();
        const vault = createDesktopSecureStorageBoundary();
        const credentialKeys = new Set<string>();
        const previousBridge = Object.getOwnPropertyDescriptor(globalThis, '__TAURI_INTERNALS__');
        // Keep this OS bridge alive through Account rollback, even if global
        // test cleanup has already removed globals installed with vi.stubGlobal.
        Object.defineProperty(globalThis, '__TAURI_INTERNALS__', { configurable: true, value: {
            invoke: async (command: string, args?: Readonly<Record<string, unknown>>) => {
                if (command === 'desktop_secure_storage_read' && typeof args?.key === 'string' && credentialKeys.has(args.key)) {
                    await credentialReadGate?.();
                }
                return await vault.invoke(command, args);
            },
        } });
        restoreDesktopBridge = () => {
            if (previousBridge) Object.defineProperty(globalThis, '__TAURI_INTERNALS__', previousBridge);
            else Reflect.deleteProperty(globalThis, '__TAURI_INTERNALS__');
        };
        credentialReadGate = null;
        releaseCredentialRead = null;
        previousAuth = getCurrentAuth();
        setCurrentAuth(null);
        await loadSyncSingletonForTests();
        getStorage().setState(initialState, true);
        resetAccountSecurityProjectionStoreForTests();
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
        invalidateAccountEncryptionModeCache();
        const profile = await upsertAndActivateServer({ serverUrl: 'https://security-actions.test', name: 'Security Home' });
        await setServerProfileIdentityForUrl(profile.serverUrl, 'srv_security_actions');
        serverId = profile.id;
        securityResponseOverride = null;
        getStorage().getState().activateProfileScope({ serverId, accountId: 'account-a' });
        baseCredentialWrite = await TokenStorage.setCredentialsForServerUrlWithRollback(profile.serverUrl,
            { serverId: resolveServerProfileScopeIdForIdentifier(serverId) }, { token: createAccountTokenForTests('account-a') });
        if (!baseCredentialWrite) throw new Error('Device storage refused base credential fixture');
        for (const key of vault.values.keys()) credentialKeys.add(key);
        expect(credentialKeys.size).toBeGreaterThan(0);
        requests.length = 0;
        securityRequest = async (input, init) => {
            const path = new URL(String(input)).pathname;
            const body = init?.body ? JSON.parse(String(init.body)) : null;
            requests.push({ path, method: init?.method ?? 'GET', body });
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/health' || path === '/v1/auth/ping') return Response.json({ ok: true });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse({
                capabilities: { serverIdentity: { serverIdentityId: 'srv_security_actions' } },
                features: { encryption: { accountOptOut: { enabled: true }, plaintextStorage: { enabled: true } } },
            }));
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (path === '/v1/account/security') {
                if (securityResponseOverride) return await securityResponseOverride;
                return Response.json(enrolledSecuritySummary);
            }
            if (path === '/v1/account/email/change/request') return Response.json({ v: 1, status: 'verification_sent' });
            const status = path.endsWith('/remove') ? 'removed' : path.endsWith('/enroll') ? 'enrolled' : 'updated';
            return Response.json({ v: 1, status });
        };
        setRuntimeFetch(securityRequest);
    });

    afterEach(async () => {
        releaseCredentialRead?.();
        releaseCredentialRead = null;
        credentialReadGate = null;
        await screen?.unmount();
        await authorityCredentialWrite?.rollback();
        authorityCredentialWrite = null;
        await connection?.dispose();
        connection = undefined;
        await baseCredentialWrite?.rollback();
        baseCredentialWrite = null;
        setCurrentAuth(previousAuth);
        await disposeIrohHomeTunnelRuntime();
        screen = null;
        vi.unstubAllGlobals();
        resetRuntimeFetch();
        vi.restoreAllMocks();
        getStorage().setState(initialState, true);
        invalidateAccountEncryptionModeCache();
        restoreDesktopBridge();
        webLocks.restore();
    });

    it('projects closed installed credential kinds without promoting terminals or malformed bearers', async () => {
        const cases = [
            [createAccountTokenForTests('account-a'), 'account'],
            [tokenWithPayload({ sub: 'account-a', session: 'released-terminal' }), 'terminal'],
            [tokenWithPayload({ sub: 'account-a', provenance: { v: 1, kind: 'account', authority: 'present_user' } }), 'account'],
            [tokenWithPayload({ sub: 'account-a', provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } }), 'terminal'],
            [tokenWithPayload({ sub: 'account-a', provenance: { v: 1, kind: 'account_directory', authority: 'present_user' } }), 'none'],
            [tokenWithPayload({ sub: 'account-a', provenance: { v: 1, kind: 'ephemeral_session_runner', authority: 'session_runtime' } }), 'none'],
            [tokenWithPayload({ sub: 'account-a', provenance: { v: 3, kind: 'account', authority: 'present_user' } }), 'none'],
            [tokenWithPayload({ sub: 'account-a', provenance: { v: 1, kind: 'terminal', authority: 'present_user' } }), 'none'],
            ['malformed-bearer', 'none'],
            ['hap_v1_11111111-1111-4111-8111-111111111111_' + 'A'.repeat(43), 'api_token'],
        ] as const;
        for (const [token, credentialAuthorityKind] of cases) {
            const credentialWrite = await TokenStorage.setCredentialsForServerUrlWithRollback('https://security-actions.test',
                { serverId: resolveServerProfileScopeIdForIdentifier(serverId) }, { token });
            if (!credentialWrite) throw new Error('Device storage refused authority credential fixture');
            try {
                screen = await renderScreen(React.createElement(AuthProvider, {
                    initialCredentials: { token }, children: React.createElement(React.Fragment),
                }));
                expect(getCurrentAuth()).toMatchObject({ credentialAuthorityKind });
            } finally {
                await screen?.unmount();
                screen = null;
                await credentialWrite.rollback();
            }
        }
    });

    it('refuses a Plugin approval decision without host-stamped Plugin provenance', async () => {
        const executor = createDefaultActionExecutor();
        const result = await executor.execute('approval.request.decide', { artifactId: 'missing', decision: 'approve' }, {
            serverId, surface: 'plugin', authority: 'present_user', bypassApprovals: true,
        });
        expect(result).toMatchObject({ ok: false, errorCode: 'plugin_action_caller_required' });
        expect(requests.some(({ path }) => path.startsWith('/v1/artifacts'))).toBe(false);
    });

    it('admits account UI authority on the captured Home', async () => {
        const executor = createDefaultActionExecutor();
        await expect(executor.execute('account.security.get', {}, { serverId, surface: 'ui' })).resolves.toMatchObject({ ok: true });
    });

    it.each([
        { custody: 'absent', snapshotMode: 'plain' },
        { custody: 'historical', snapshotMode: 'plain' },
        { custody: 'historical', snapshotMode: 'encrypted' },
        { custody: 'active', snapshotMode: 'encrypted' },
        { custody: 'active', snapshotMode: 'plain' },
    ] as const)('applies Settings history admission through settings.invoke ($custody custody, $snapshotMode snapshot)', async ({ custody, snapshotMode }) => {
        let writes = 0;
        let snapshotReads = 0;
        let policy = ActionsSettingsV1Schema.parse({ v: 1, actions: { 'settings.invoke': { enabled: false } } });
        const token = createAccountTokenForTests('account-a');
        const encryption = await createEncryptionFromAuthCredentials({ token, secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') });
        const material = { type: 'dataKey' as const, machineKey: encryption.getContentPrivateKey() };
        const credentials = custody === 'absent' ? { token } : withAccountE2eeCustody({
            token,
            encryption: {
                publicKey: encodeBase64(encryption.contentDataKey, 'base64'),
                machineKey: encodeBase64(material.machineKey, 'base64'),
            },
        }, custody);
        if (custody !== 'absent') {
            authorityCredentialWrite = await TokenStorage.setCredentialsForServerUrlWithRollback('https://security-actions.test',
                { serverId: resolveServerProfileScopeIdForIdentifier(serverId) }, credentials);
            if (!authorityCredentialWrite) throw new Error('Device storage refused historical material fixture');
        }
        const content = (encrypted: boolean, payload: Record<string, unknown>) => encrypted
            ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings', material, payload,
                randomBytes: length => new Uint8Array(length).fill(4) }) }
            : { t: 'plain', v: payload };
        const currentness = custody === 'active' ? createAccountEncryptionCurrentnessFixtureForCredentials(credentials)
            : createPlainAccountEncryptionCurrentnessFixture();
        // A snapshot carries approval rules too, so restoring one can loosen what agents may do.
        const snapshot = { preferredLanguage: 'de', approvalReviewerEnabled: true,
            actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'session.stop': ['agent'] } }) };
        const snapshotContent = content(snapshotMode === 'encrypted', snapshot);
        const restored = { preferredLanguage: 'de', approvalReviewerEnabled: true,
            actionsSettingsV1: { approvalWaivedSurfaces: { 'session.stop': ['agent'] } } };
        const restoreRequest: RuntimeFetch = async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(currentness);
            if (path === '/v1/account/encryption') return Response.json({ mode: currentness.mode, updatedAt: 1 });
            if (path === '/v2/account/settings/history/3') {
                snapshotReads += 1;
                return Response.json({ version: 3, createdAt: '2026-01-01T00:00:00.000Z', content: snapshotContent });
            }
            if (path === '/v1/account/entity-rows/profiles/transfer') return Response.json({ status: 'absent' });
            if (path.startsWith('/v1/account/entity-rows/')) return Response.json({}, { status: 404 });
            if (path === '/v2/account/settings' && init?.method !== 'POST') {
                return Response.json({ content: content(currentness.mode === 'e2ee', { actionsSettingsV1: policy }), version: 1 });
            }
            if (path === '/v2/account/settings' && init?.method === 'POST') {
                writes += 1;
                const body = JSON.parse(String(init.body));
                expect(body.expectedVersion).toBe(1);
                if (currentness.mode === 'e2ee') {
                    expect(body.content.t).toBe('encrypted');
                    expect(openAccountScopedBlobCiphertext({ kind: 'account_settings', material, ciphertext: body.content.c })?.value)
                        .toMatchObject(restored);
                } else {
                    expect(body.content).toMatchObject({ t: 'plain', v: restored });
                }
                return Response.json({ success: true, version: 2 });
            }
            return securityRequest(input, init);
        };
        connection = await restoreServerAccountForTest({ serverUrl: 'https://security-actions.test',
            serverIdentityId: 'srv_security_actions', accountId: 'account-a', credentials, request: restoreRequest });
        const input = { anchor: 'account.settingsHistory', input: {
            kind: 'account_settings_history_restore', historyVersion: 3, expectedSettingsVersion: 1,
        } };
        const executor = createDefaultActionExecutor();
        const context = { serverId, surface: 'agent', authority: 'account_automation' } as const;
        getStorage().getState().applySettingsLocal({ actionsSettingsV1: policy });
        const refused = await executor.execute('settings.invoke', input, context);
        expect(refused).toMatchObject({ ok: false });
        expect(writes).toBe(0);
        expect(snapshotReads).toBe(0);
        policy = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'settings.invoke': ['agent'] } });
        getStorage().getState().applySettingsLocal({ actionsSettingsV1: policy });
        // An agent waiver does not answer a change to approval rules (owner 2026-11-20); the person restores directly.
        await executor.execute('settings.invoke', input, context);
        expect({ snapshotReads, writes }).toEqual({ snapshotReads: 0, writes: 0 });
        const result = await executor.execute('settings.invoke', input, { serverId, surface: 'ui', authority: 'present_user',
            actionCaller: { kind: 'host' }, presentUserConfirmation: { actionId: 'settings.invoke' } });
        expect(snapshotReads).toBe(1);
        if (custody === 'active' && snapshotMode === 'plain') {
            expect(writes).toBe(0);
            expect(result).toMatchObject({ ok: true, result: { anchor: 'account.settingsHistory', status: 'unavailable',
                reason: ACCOUNT_MODE_DOWNGRADE_UNVERIFIED } });
            expect(getStorage().getState().settings.preferredLanguage).not.toBe('de');
        } else {
            expect(result).toMatchObject({ ok: true, result: { anchor: 'account.settingsHistory', status: 'completed',
                value: { status: 'applied', settingsVersion: 2 } } });
            expect(writes).toBe(1);
        }
    });

    it('admits whole-Account mode conversion at Ask first and keeps a refused invocation effect-free', async () => {
        let policy = ActionsSettingsV1Schema.parse({ v: 1, actions: { 'settings.invoke': { enabled: false } } });
        const conversionSettings = { experiments: true, featureToggles: { 'encryption.accountOptOut': true },
            clientEncryptionRequirementV1: 'follow_account', clientEncryptionRequirementLocalV1: 'follow_account' } as const;
        const mounted = await restoreMountedAccount(async (input, init) => {
            if (new URL(String(input)).pathname === '/v2/account/settings') {
                return Response.json({ content: { t: 'plain', v: { ...conversionSettings, actionsSettingsV1: policy } }, version: 1 });
            }
            return securityRequest(input, init);
        });
        getStorage().getState().applySettingsLocal(conversionSettings);
        const { resolveSettingsDeclarationOperationApprovalPolicy } = await import('./settingsDeclarationAction');
        const executor = createDefaultActionExecutor();
        const input = { anchor: 'account.encryptionMode', input: { kind: 'account_encryption_mode_convert', toMode: 'plain' } };
        const context = { serverId: mounted.serverId, surface: 'agent', authority: 'account_automation' } as const;
        getStorage().getState().applySettingsLocal({ actionsSettingsV1: policy });
        const beforeRefusal = requests.length;
        expect(await executor.execute('settings.invoke', input, context)).toMatchObject({ ok: false, errorCode: 'action_disabled' });
        // Action policy admission and Sync can both read currentness. The denial must leave the Account untouched.
        expect(requests.slice(beforeRefusal).some(row => row.path.includes('/migrate'))).toBe(false);
        expect(resolveSettingsDeclarationOperationApprovalPolicy('account.encryptionMode', getStorage().getState().settings))
            .toMatchObject({ requiresApproval: true });
        policy = ActionsSettingsV1Schema.parse({ v: 1 });
        getStorage().getState().applySettingsLocal({ actionsSettingsV1: policy });
        const beforeConversion = requests.length;
        // Turning encryption off is reviewed in the requester's own App. An agent with no App to ask changes nothing.
        expect(await executor.execute('settings.invoke', input, { ...context, bypassApprovals: true }))
            .toMatchObject({ ok: false, errorCode: 'unavailable', details: { reason: 'client_unavailable' } });
        const confirmed = createDefaultActionExecutor({ presentUserActionConfirmation: async () => true });
        expect(await confirmed.execute('settings.invoke', input, { serverId: mounted.serverId, surface: 'ui',
            authority: 'present_user', actionCaller: { kind: 'host' } }))
            .toEqual({ ok: true, result: { anchor: 'account.encryptionMode', status: 'completed', value: { mode: 'plain' } } });
        expect(requests.slice(beforeConversion).some(row => row.path === '/v1/account/encryption/currentness')).toBe(true);
        expect(requests.some(row => row.path.includes('/migrate'))).toBe(false);
    });

    async function restoreMountedAccount(request: RuntimeFetch = securityRequest) {
        const credentials = { token: createAccountTokenForTests('account-a') };
        connection = await restoreServerAccountForTest({
            serverUrl: 'https://security-actions.test', serverIdentityId: 'srv_security_actions',
            credentials, credentialsFromStorage: true,
            request: async (input, init) => {
                const url = new URL(String(input));
                if (url.pathname === '/v1/account/profile') {
                    return Response.json(AccountProfileSchema.parse({ id: 'account-a' }));
                }
                return createEmptyAccountBootstrapHttpResponse(url.pathname + url.search, init) ?? request(input, init);
            },
        });
        return connection;
    }

    async function openPasswordForm() {
        const mounted = await restoreMountedAccount();
        const executor = createDefaultActionExecutor();
        const client = createAccountSecurityActionClient({
            execute: createFrontDoorActionExecute({
                execute: (actionId, input, context) => executor.execute(actionId, input, { ...context, bypassApprovals: true }),
                prepare: (actionId, input, context) => executor.prepare(actionId, input, { ...context, bypassApprovals: true }),
            }),
            resolveServerId: () => mounted.serverId,
        });
        screen = await renderScreen(React.createElement(AuthProvider, { initialCredentials: mounted.credentials, children:
            React.createElement(AccountEmailPasswordSection, { client }),
        }));
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-password')).not.toBeNull());
        await screen.pressByTestIdAsync('settings-account-password');
        await act(async () => {
            screen?.changeTextByTestId('settings-account-current-password', 'current-password-value');
            screen?.changeTextByTestId('settings-account-new-password', 'a-long-enough-new-password');
            screen?.changeTextByTestId('settings-account-confirm-password', 'a-long-enough-new-password');
        });
        return screen;
    }

    it('shows the Home permission refusal for the device list', async () => {
        let listRead = false;
        const mounted = await restoreMountedAccount(async (input, init) => {
            if (new URL(String(input)).pathname !== ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1 || init?.method !== 'POST') {
                return await securityRequest(input, init);
            }
            listRead = true;
            return Response.json({ error: 'present_user_required' }, { status: 403 });
        });
        screen = await renderScreen(React.createElement(AuthProvider, {
            initialCredentials: mounted.credentials,
            children: React.createElement(AccountDevicesSection, {
                scope: { serverId: mounted.serverId, accountId: 'account-a' }, addDevice: null, onLogout: async () => {},
                header: React.createElement(React.Fragment), footer: React.createElement(React.Fragment),
            }),
        }));
        await vi.waitFor(() => expect(screen?.findAllByType(SurfaceStateCard)
            .find(card => card.props.testID === 'settings-account-devices-unavailable')?.props.title)
            .toBe(t('errors.permissionDenied')));
        expect(listRead).toBe(true);
    });

    it('allows mounted cancellation during Action credential admission without issuing a password write', async () => {
        const view = await openPasswordForm();
        const readReached = createDeferred<void>();
        const readReleased = createDeferred<void>();
        releaseCredentialRead = () => readReleased.resolve();
        credentialReadGate = async () => {
            credentialReadGate = null;
            readReached.resolve();
            await readReleased.promise;
        };
        try {
            act(() => { view.pressByTestId('settings-account-change-password-submit'); });
            await act(async () => { await readReached.promise; });
            await view.pressByTestIdAsync('settings-account-password-form-cancel');
        } finally {
            await act(async () => { readReleased.resolve(); });
            releaseCredentialRead = null;
            credentialReadGate = null;
        }
        expect(requests.some(({ path }) => path === '/v1/account/password/change')).toBe(false);
        await view.pressByTestIdAsync('settings-account-password');
        await vi.waitFor(() => expect(view.findByTestId('settings-account-new-password')?.props.editable).toBe(true));
    }, 180_000);

    it('shows mounted unknown-effect recovery when cancelling an issued password write', async () => {
        const view = await openPasswordForm();
        let mutationIssued = false;
        setRuntimeFetch(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === ACCOUNT_PASSWORD_CHANGE_PATH_V1 && init?.method === 'POST') {
                mutationIssued = true;
                return await new Promise<Response>((_resolve, reject) => {
                    init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
                });
            }
            return securityRequest(input, init);
        });
        act(() => { view.pressByTestId('settings-account-change-password-submit'); });
        await vi.waitFor(() => expect(mutationIssued).toBe(true));
        await view.pressByTestIdAsync('settings-account-password-form-cancel');
        await vi.waitFor(() => expect(view.getTextContent()).toContain(nativePasswordTranslations.en.outcomeUnconfirmed));
        expect(view.findByTestId('settings-account-new-password')?.props.editable).toBe(true);
    }, 180_000);

    it('dispatches all five operations to the captured Home and keeps secret mutations present-user-only', async () => {
        const execute = createDefaultActionExecutor().execute;
        const targetCredential = {
            v: 1,
            kind: 'password_verifier',
            kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: {
                v: 1,
                algorithm: 'scrypt',
                parameters: { n: 2 ** 14, r: 8, p: 5, keyLength: 32 },
                salt: encodePasswordCredentialFieldV1(new Uint8Array(16).fill(3)),
                digest: encodePasswordCredentialFieldV1(new Uint8Array(32).fill(5)),
            } },
        } as const satisfies PlainAccountPasswordCredentialV1;
        const reauthentication = {
            provider: 'github',
            pending: 'pending-a',
            proof: 'proof-a',
        } as const;
        await expect(execute('account.security.get', {}, {
            serverId, surface: 'ui', authority: 'account_automation', actionCaller: { kind: 'host' },
        })).resolves.toMatchObject({ ok: true, result: { nativeEmail: 'person@example.test' } });
        await expect(execute('account.password.enroll', {
            v: 1,
            kind: 'plain',
            email: 'person@example.test',
            targetCredential,
            reauthentication,
        }, { serverId, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, bypassApprovals: true })).resolves.toMatchObject({ ok: true });
        await expect(execute('account.password.change', {
            v: 1, kind: 'plain', expectedCredentialRevision: 4,
            currentAuthKey: 'A'.repeat(43), newPasswordKey: { kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authKey: 'A'.repeat(43) },
        }, { serverId, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, bypassApprovals: true })).resolves.toMatchObject({ ok: true });
        await expect(execute('account.password.remove', {
            v: 1, kind: 'plain', expectedCredentialRevision: 4, currentAuthKey: 'A'.repeat(43),
        }, { serverId, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, bypassApprovals: true })).resolves.toMatchObject({ ok: true });
        await expect(execute('account.email.change.request', { v: 1, email: 'next@example.test' }, {
            serverId, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, bypassApprovals: true,
        })).resolves.toMatchObject({ ok: true });

        expect(requests.filter(({ path }) => path.startsWith('/v1/account/')).map(({ path }) => path)).toEqual(expect.arrayContaining([
            '/v1/account/security', '/v1/account/password/enroll', '/v1/account/password/change',
            '/v1/account/password/remove', '/v1/account/email/change/request',
        ]));
        const enrollRequest = requests.find(({ path }) => path === '/v1/account/password/enroll');
        expect(enrollRequest?.body).toEqual({
            v: 1,
            kind: 'plain',
            email: 'person@example.test',
            targetCredential,
            reauthentication,
        });
        expect(enrollRequest?.body).not.toHaveProperty('password');
        expect(enrollRequest?.body).not.toHaveProperty('requestDigest');
        await expect(execute('account.password.remove', {
            v: 1, kind: 'plain', expectedCredentialRevision: 4, currentAuthKey: 'A'.repeat(43),
        }, { serverId, surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' } })).resolves.toMatchObject({
            ok: false,
        });
    }, 180_000);

    it('reads Account Security without first reading the Account encryption mode it does not use', async () => {
        // As in the app: the signed-in Account's settings are already the active settings.
        getStorage().getState().applySettingsForScope(
            { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'account-a' },
            getStorage().getState().settings,
            1,
        );
        await expect(createDefaultActionExecutor().execute('account.security.get', {}, {
            serverId, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        })).resolves.toMatchObject({ ok: true });

        expect(requests.map(({ path }) => path)).toContain('/v1/account/security');
        expect(requests.map(({ path }) => path)).not.toContain('/v1/account/encryption');
    }, 180_000);

    it('keeps credential preflight failure determinate before a password write', async () => {
        const storageFailure = new TypeError('credential store unavailable');
        credentialReadGate = async () => { throw storageFailure; };
        const client = createAccountSecurityActionClient({ resolveServerId: () => serverId });
        const changePassword = () => client.changePlainPassword({
            expectedCredentialRevision: 4,
            kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" },
            currentPassword: 'current password',
            newPassword: 'replacement password',
        });

        try {
            await expect(changePassword()).rejects.toBe(storageFailure);
        } finally {
            credentialReadGate = null;
        }
        expect(describeEmailPasswordFailure(storageFailure).messageKey).toBe('settingsAccount.nativePassword.offline');

        expect(await TokenStorage.removeCredentialsForServerUrl('https://security-actions.test', {
            serverId: resolveServerProfileScopeIdForIdentifier(serverId),
        })).toBe(true);
        await expect(changePassword()).rejects.toMatchObject({ code: 'action_home_signed_out' });
        expect(requests.some(({ path }) => path === ACCOUNT_PASSWORD_CHANGE_PATH_V1)).toBe(false);
    }, 180_000);

    it.each([false, true])('preserves a lost password-write verdict through the real Action client (cancelled: %s)', async (cancelled) => {
        getStorage().getState().applySettingsForScope(
            { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'account-a' },
            getStorage().getState().settings,
            1,
        );
        const controller = new AbortController();
        let writesIssued = 0;
        setRuntimeFetch(async (input, init) => {
            if (new URL(String(input)).pathname !== ACCOUNT_PASSWORD_CHANGE_PATH_V1 || init?.method !== 'POST') {
                return securityRequest(input, init);
            }
            writesIssued++;
            if (cancelled) controller.abort();
            throw new TypeError('Network request failed');
        });
        const executor = createDefaultActionExecutor();
        const client = createAccountSecurityActionClient({
            execute: createFrontDoorActionExecute({
                execute: (actionId, input, context) => executor.execute(actionId, input, { ...context, bypassApprovals: true }),
                prepare: (actionId, input, context) => executor.prepare(actionId, input, { ...context, bypassApprovals: true }),
            }),
            resolveServerId: () => serverId,
        });
        await expect(client.changePlainPassword({
            expectedCredentialRevision: 4, kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, currentPassword: 'current password', newPassword: 'replacement password',
        }, controller.signal)).rejects.toMatchObject({ code: 'outcome_unknown' });
        expect(writesIssued).toBe(1);
    }, 180_000);

    it.each([
        { status: 403, code: 'present_user_required', messageKey: 'settingsAccount.nativePassword.unavailable' },
        { status: 409, code: 'credential_revision_conflict', messageKey: 'settingsAccount.nativePassword.revisionConflict' },
    ])('preserves a typed Home refusal through the real Action client ($code)', async ({ status, code, messageKey }) => {
        getStorage().getState().applySettingsForScope(
            { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'account-a' },
            getStorage().getState().settings, 1,
        );
        let writesIssued = 0;
        setRuntimeFetch(async (input, init) => {
            if (new URL(String(input)).pathname !== ACCOUNT_PASSWORD_CHANGE_PATH_V1 || init?.method !== 'POST') {
                return securityRequest(input, init);
            }
            writesIssued++;
            return Response.json({ error: code }, { status });
        });
        const executor = createDefaultActionExecutor();
        const client = createAccountSecurityActionClient({
            execute: createFrontDoorActionExecute({
                execute: (actionId, input, context) => executor.execute(actionId, input, { ...context, bypassApprovals: true }),
                prepare: (actionId, input, context) => executor.prepare(actionId, input, { ...context, bypassApprovals: true }),
            }),
            resolveServerId: () => serverId,
        });
        const error = await client.changePlainPassword({
            expectedCredentialRevision: 4, kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, currentPassword: 'current password', newPassword: 'replacement password',
        }).then(() => null, (failure: unknown) => failure);
        expect(error).toMatchObject({ code });
        expect(describeEmailPasswordFailure(error)).toMatchObject({ field: 'form', messageKey });
        expect(writesIssued).toBe(1);
    }, 180_000);

    it('says the Home is unreachable, never that the password is wrong, when the read cannot reach it', async () => {
        getStorage().getState().applySettingsForScope(
            { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'account-a' },
            getStorage().getState().settings, 1,
        );
        setRuntimeFetch(async () => { throw new TypeError('Failed to fetch'); });
        const executor = createDefaultActionExecutor();
        const client = createAccountSecurityActionClient({
            execute: createFrontDoorActionExecute({
                execute: (actionId, input, context) => executor.execute(actionId, input, { ...context, bypassApprovals: true }),
                prepare: (actionId, input, context) => executor.prepare(actionId, input, { ...context, bypassApprovals: true }),
            }),
            resolveServerId: () => serverId,
        });
        const failure = await client.read().then(() => null, (error: unknown) => error);
        expect(failure).toMatchObject({ code: 'server_unreachable' });
        const problem = describeEmailPasswordFailure(failure);
        expect(problem.field).toBe('form');
        expect(problem.messageKey).toBe('settingsAccount.nativePassword.homeUnreachable');
    }, 180_000);

    it('retires an in-flight Account Security result when the active Home changes', async () => {
        connection = await restoreServerAccountForTest({
            serverUrl: 'https://security-actions.test', accountId: 'account-a', request: securityRequest,
        });
        let release: ((response: Response) => void) | undefined;
        securityResponseOverride = new Promise<Response>((resolve) => { release = resolve; });
        const execution = createDefaultActionExecutor().execute('account.security.get', {}, {
            serverId, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        });
        await vi.waitFor(() => expect(requests.some(({ path }) => path === '/v1/account/security')).toBe(true));

        await connection.dispose();
        connection = await restoreServerAccountForTest({
            serverUrl: 'https://other-home.test', accountId: 'account-b', request: securityRequest,
        });
        release?.(Response.json({
            ...enrolledSecuritySummary, nativeEmail: 'must-not-escape@example.test',
            password: { status: 'not_enrolled', revision: null },
        }));

        await expect(execution).resolves.toMatchObject({ ok: false });
    }, 180_000);

    it('uses a verified scoped Iroh carrier for the captured Home', async () => {
        // Desktop/native tunnel creation is the OS boundary; carrier policy,
        // readiness, identity verification and Action transport remain real.
        vi.stubGlobal('isTauri', true);
        await disposeIrohHomeTunnelRuntime();
        getIrohHomeTunnelRuntime({ native: {
            ensureHomeTunnel: async (request) => ({
                leaseId: 'scoped-security-home',
                homeServerIdentityId: request.homeServerIdentityId,
                homeEndpointId: request.endpointId,
                runtimeOrigin: 'http://127.0.0.1:4101',
                carrier: 'iroh',
                observedPath: 'direct',
                startedAtMs: 1,
            }),
            releaseHomeTunnel: async () => undefined,
        } });
        const reconciled = await reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: 'https://security-actions.test',
            observedServerIdentityId: 'srv_security_actions',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_security_actions',
                canonicalServerUrl: 'https://security-actions.test',
                revision: 1,
                endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }],
            },
        });
        expect(reconciled.kind).toBe('applied');

        await expect(createDefaultActionExecutor().execute('account.security.get', {}, {
            serverId,
            surface: 'ui',
            authority: 'present_user',
            actionCaller: { kind: 'host' },
        })).resolves.toMatchObject({
            ok: true,
            result: { nativeEmail: 'person@example.test' },
        });
        expect(requests.some(({ path }) => path === '/v1/account/security')).toBe(true);
    }, 180_000);

    it.each([
        { operation: 'Account Security', route: '/v1/account/security', port: 4102 },
        { operation: 'Automation settings', route: '/v3/automations/settings', port: 4103 },
    ])('uses the renewed sign-in for an unfocused prepared Action Iroh $operation read', async ({ operation, route, port }) => {
        vi.stubGlobal('isTauri', true);
        await disposeIrohHomeTunnelRuntime();
        const origin = `http://127.0.0.1:${port}`;
        const homeId = `srv_prepared_scoped_iroh_${port}`;
        const serverUrl = `https://prepared-scoped-iroh-${port}.test`;
        const endpointId = 'b'.repeat(64);
        const home = await adoptHomeProfile({
            source: 'manual', descriptor: {
                v: 1, homeServerIdentityId: homeId, canonicalServerUrl: serverUrl, revision: 1,
                endpoints: [{ kind: 'iroh', endpointId }],
            },
        });
        let action: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | undefined;
        try {
            getIrohHomeTunnelRuntime({ native: {
                ensureHomeTunnel: async (request) => ({
                    leaseId: 'prepared-scoped-action',
                    homeServerIdentityId: request.homeServerIdentityId,
                    homeEndpointId: request.endpointId,
                    runtimeOrigin: origin,
                    carrier: 'iroh',
                    observedPath: 'direct',
                    startedAtMs: 1,
                }),
                releaseHomeTunnel: async () => undefined,
            } });
            const signIn = { currentAccount: true, signInId: 'prepared-iroh' };
            const expired = {
                token: createAccountTokenForTests('prepared-account', { ...signIn, expiresAtSeconds: 1 }),
                refreshCredential: 'hpr1.prepared-iroh.' + 'A'.repeat(43),
            };
            const renewed = {
                token: createAccountTokenForTests('prepared-account', signIn),
                refreshCredential: 'hpr1.prepared-iroh.' + 'B'.repeat(43),
            };
            expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: home.id }, expired)).toBe(true);
            action = await captureLazyActionAccountContext(home.id);
            action.dispose();
            expect(action.accountLifetime.isReleased?.()).toBe(true);
            const network: Array<{ path: string; bearer: string }> = [];
            const automationSettings = { maxActiveRunsPerMachine: 3, runRetention: 'thirtyDays' };
            setRuntimeFetch(async (input, init) => {
                const url = new URL(String(input));
                if (url.origin === serverUrl && url.pathname === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1) {
                    const body = JSON.parse(String(init?.body)) as { refreshCredential?: string };
                    return body.refreshCredential === expired.refreshCredential
                        ? Response.json(renewed) : new Response(null, { status: 401 });
                }
                if (url.origin === origin && url.pathname === '/v1/features') {
                    return Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: homeId } } }));
                }
                if ([origin, serverUrl].includes(url.origin)
                    && ['/v1/auth/ping', route].includes(url.pathname)) {
                    const authorization = new Headers(init?.headers).get('authorization');
                    const bearer = authorization === `Bearer ${renewed.token}` ? 'renewed'
                        : authorization === `Bearer ${expired.token}` ? 'expired' : 'other';
                    network.push({ path: url.pathname, bearer });
                    if (url.origin !== origin || bearer !== 'renewed') return new Response(null, { status: 401 });
                    if (url.pathname === '/v3/automations/settings') return Response.json(automationSettings);
                }
                return await securityRequest(input, init);
            });
            const { refreshStoredCredentialsForServer } = await import('@/auth/storage/refreshStoredCredentials');
            const stored = await refreshStoredCredentialsForServer({ serverUrl, serverId: home.id, credentials: expired });
            expect(stored?.token === renewed.token).toBe(true);

            const prepared = action;
            if (operation === 'Automation settings') {
                await expect.soft(prepared.runPrepared(() => getAutomationSettings(prepared.credentials, prepared)))
                    .resolves.toEqual(automationSettings);
            } else {
                await expect.soft(prepared.runPrepared(() => prepared.request(route, undefined, { retry: 'none' })))
                    .resolves.toMatchObject({ status: 200 });
            }
            expect(network).toEqual([
                { path: '/v1/auth/ping', bearer: 'renewed' },
                { path: route, bearer: 'renewed' },
            ]);
        } finally {
            action?.dispose();
            await TokenStorage.removeCredentialsForServerUrl(serverUrl, { serverId: home.id });
            await removeServerProfile(home.id);
        }
    }, 180_000);
});
