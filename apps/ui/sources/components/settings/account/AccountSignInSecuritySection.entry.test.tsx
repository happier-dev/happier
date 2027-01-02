import React, { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { AccountSecurityGetResponseV1Schema } from '@happier-dev/protocol/auth/accountSecurity';
import { AuthEntryProjectionV1Schema } from '@happier-dev/protocol/auth/entry';

import { createDeferred, createRootLayoutFeaturesResponse, flushHookEffects, renderHook, renderScreen } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';

installSettingsViewCommonModuleMocks({ storage: 'real' });
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { AccountSignInSecuritySection } = await import('./AccountSignInSecuritySection');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { useAuthEntryOptions } = await import('@/components/account/auth/useAuthEntryOptions');
const { storage } = await import('@/sync/domains/state/storage');
const { t } = await import('@/text');

const endpoint = 'https://account-entry.example.test';
const entryPath = '/v1/auth/entry';
const recoveryKey = 'settings-account-signin-recovery-key';
const githubConnect = 'settings-account-identity-github-connect';
const passwordRow = 'settings-account-email-password';
const connect = (methodId: string, mode: 'keyed' | 'keyless') => ({
    kind: 'authenticate', methodId, action: 'connect', mode, origin: 'home',
    presentation: { displayName: methodId },
});
const homeEntry = (signedIn: boolean) => AuthEntryProjectionV1Schema.parse({
    v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
    actions: [
        {
            kind: 'authenticate', methodId: 'key_challenge', action: 'login', mode: 'keyed', origin: 'home',
            presentation: { displayName: 'Recovery key' },
        },
        ...(signedIn ? [connect('github', 'keyed'), connect('email_password', 'keyless')] : []),
    ],
});

let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

afterEach(async () => {
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
});

it('asks as the signed Account, replacing only the reserved connection row before Recovery key', async () => {
    const accountId = 'account-a';
    const credentials = {
        token: createAccountTokenForTests(accountId, { currentAccount: true }),
        secret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    };
    const serverId = await homes.addHome({
        name: 'Studio', serverUrl: endpoint, serverIdentityId: 'srv_account_entry',
        accountId, credentials, currentAccount: true, accountEncryptionMode: 'e2ee',
    });
    const features = createRootLayoutFeaturesResponse({
        capabilities: { auth: { methods: [
            { id: 'github', actions: [{ id: 'connect', enabled: true, mode: 'keyed' }] },
            { id: 'email_password', actions: [{ id: 'connect', enabled: true, mode: 'keyless' }] },
        ] } },
    });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    homes.answer(serverId, '/v1/account/profile', { body: AccountProfileSchema.parse({ id: accountId }) });
    homes.answer(serverId, '/v1/account/encryption/currentness', {
        body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
    });
    const pending = createDeferred<void>();
    const publicEntry = homeEntry(false);
    const signedEntry = homeEntry(true);
    let holdEntry = false;
    homes.answer(serverId, `POST ${entryPath}`, {
        select: (_input, { init }) => ({
            body: new Headers(init?.headers).get('authorization') === `Bearer ${credentials.token}` ? signedEntry : publicEntry,
            ...(holdEntry ? { respondAfter: pending.promise } : {}),
        }),
    });

    connection = await restoreServerAccountForTest({
        serverUrl: endpoint, serverIdentityId: 'srv_account_entry', credentials,
        request: async (input, init) => {
            const response = await homes.request(input, init);
            const url = new URL(String(input));
            return response.status === 404 ? createEmptyAccountBootstrapHttpResponse(url.pathname + url.search, init) ?? response : response;
        },
    });
    await vi.waitFor(() => expect(storage.getState().profile.id).toBe(accountId));

    const welcome = await renderHook(() => useAuthEntryOptions(), {
        wrapper: ({ children }) => <InjectedAuthProvider credentials={null}>{children}</InjectedAuthProvider>,
    });
    await vi.waitFor(() => expect(homes.requestsFor(entryPath).map(({ token }) => token)).toEqual([null]));
    await welcome.unmount();

    const security = AccountSecurityGetResponseV1Schema.parse({
        v: 1, encryptionMode: 'e2ee', nativeEmail: null,
        password: { status: 'not_enrolled', revision: null },
    });
    const renderCommit = vi.fn();
    const renderAccount = (accountCredentials: typeof credentials | null) => renderScreen(
        <InjectedAuthProvider credentials={accountCredentials}>
            <React.Profiler id="account-sign-in" onRender={renderCommit}>
                <AccountSignInSecuritySection
                    homeName="Studio" security={{ kind: 'ready', projection: security }}
                    profile={storage.getState().profile} credentials={accountCredentials}
                    applyProfile={storage.getState().applyProfile}
                />
            </React.Profiler>
        </InjectedAuthProvider>,
    );
    // The signed-in shell has already discovered the Home's published methods before opening Settings.
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features } });
    holdEntry = true;
    const account = await renderAccount(credentials);
    const isPlaceholder = (id: string) => /^settings-account-identity-reserve-skeleton:\d+$/.test(id);
    const signInRows = () => collectRenderedTestIds(account.tree.toJSON()).filter((id) =>
        id === recoveryKey || id === passwordRow || id === githubConnect || isPlaceholder(id),
    );
    const initialRows = signInRows();
    await vi.waitFor(() => expect(homes.requestsFor(entryPath).map(({ token }) => token)).toEqual([null, credentials.token]));
    expect(initialRows).toEqual([passwordRow, expect.stringMatching(/^settings-account-identity-reserve-/), recoveryKey]);
    await act(async () => { pending.resolve(); });
    await vi.waitFor(() => expect(signInRows()).toEqual([passwordRow, githubConnect, recoveryKey]));
    const arrivedRows = signInRows();
    expect(initialRows.filter(isPlaceholder)).toHaveLength(arrivedRows.filter((id) => id === githubConnect).length);
    expect(arrivedRows.indexOf(recoveryKey)).toBe(initialRows.indexOf(recoveryKey));
    expect(renderCommit).toHaveBeenCalled();
    renderCommit.mockClear();
    await act(async () => { storage.setState(({ isDataReady }) => ({ isDataReady: !isDataReady })); });
    expect(renderCommit).not.toHaveBeenCalled();
    expect(homes.requestsFor(entryPath)).toHaveLength(2);
    await account.unmount();

    holdEntry = false;
    const reopened = await renderAccount(credentials);
    try {
        expect(reopened.findByTestId(githubConnect)).not.toBeNull();
        await flushHookEffects();
        expect(homes.requestsFor(entryPath).map(({ token }) => token)).toEqual([null, credentials.token]);
    } finally {
        await reopened.unmount();
    }

    // A linked provider changes the catalog inputs even when the Account page is closed.
    homes.answer(serverId, '/v1/account/profile', { body: AccountProfileSchema.parse({
        id: accountId,
        linkedProviders: [{
            id: 'github', login: 'alice', displayName: 'Alice', avatarUrl: null,
            profileUrl: null, showOnProfile: false,
        }],
    }) });
    const { sync } = await import('@/sync/sync');
    await act(async () => { await sync.refreshProfile(); });
    expect(storage.getState().profile.linkedProviders?.map(provider => provider.id)).toEqual(['github']);
    expect(homes.requestsFor(entryPath).map(({ token }) => token)).toEqual([null, credentials.token]);
    const linked = await renderAccount(credentials);
    try {
        await vi.waitFor(() => expect(homes.requestsFor(entryPath).map(({ token }) => token))
            .toEqual([null, credentials.token, credentials.token]));
    } finally {
        await linked.unmount();
    }

    const signedOut = await renderAccount(null);
    expect(signedOut.findByTestId(githubConnect)).toBeNull();
    await vi.waitFor(() => expect(homes.requestsFor(entryPath).map(({ token }) => token))
        .toEqual([null, credentials.token, credentials.token, null]));
    expect(signedOut.findByTestId(githubConnect)).toBeNull();
    await signedOut.unmount();
});

it.each([
    { mode: 'plain', accountOptOut: false, leads: true },
    { mode: 'e2ee', accountOptOut: true, leads: true },
    { mode: 'e2ee', accountOptOut: false, leads: false },
] as const)('uses the Account Home in All Homes ($mode, opt-out=$accountOptOut)', async ({ mode, accountOptOut, leads }) => {
    const credentials = { token: createAccountTokenForTests('account-a', { currentAccount: true }) };
    const serverId = await homes.addHome({
        name: 'Studio', serverUrl: endpoint, serverIdentityId: 'srv_account_entry',
        accountId: 'account-a', credentials, currentAccount: true, accountEncryptionMode: mode,
    });
    const peerServerId = await homes.addHome({
        name: 'Other', serverUrl: 'https://other-account-entry.example.test', serverIdentityId: 'srv_other_account_entry',
        accountId: 'account-b', active: false,
    });
    const features = createRootLayoutFeaturesResponse({
        features: { encryption: { plaintextStorage: { enabled: true }, accountOptOut: { enabled: accountOptOut } } },
        capabilities: { encryption: { storagePolicy: 'optional' } },
    });
    const peerFeatures = createRootLayoutFeaturesResponse({
        features: { encryption: { plaintextStorage: { enabled: false }, accountOptOut: { enabled: false } } },
        capabilities: { encryption: { storagePolicy: 'required_e2ee' } },
    });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    homes.answer(serverId, `POST ${entryPath}`, { body: homeEntry(true) });
    homes.answer(peerServerId, '/v1/features', { body: peerFeatures });
    homes.answer(peerServerId, '/v1/features/authenticated', { body: peerFeatures });
    const { selectAllHomes, loadEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
    await selectAllHomes({ scope: 'device' });
    expect(loadEffectiveHomeViewState()?.activeTargetKind).toBe('group');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    primeServerFeaturesSnapshot({ serverId: peerServerId, snapshot: { status: 'ready', features: peerFeatures } });
    const screen = await renderScreen(
        <InjectedAuthProvider credentials={credentials}>
            <AccountSignInSecuritySection
                homeName="Studio" credentials={credentials}
                security={{ kind: 'ready', projection: AccountSecurityGetResponseV1Schema.parse({
                    v: 1, encryptionMode: mode, nativeEmail: null, password: { status: 'not_enrolled', revision: null },
                }) }}
                profile={storage.getState().profile} applyProfile={storage.getState().applyProfile}
            />
        </InjectedAuthProvider>,
    );
    try {
        const [header] = screen.tree.root.findAll(node => node.props.title === t('settingsAccount.moreSecurity')
            && typeof node.props.onPress === 'function');
        await act(async () => { header?.props.onPress(); });
        await vi.waitFor(() => expect(screen.findByTestId('settings-account-encryption')).not.toBeNull());
        await flushHookEffects();
        expect(typeof screen.findByTestId('settings-account-encryption')?.props.onPress).toBe(leads ? 'function' : 'undefined');
    } finally {
        await screen.unmount();
    }
});

it.each([
    { says: 'a recovery key would replace the certificate', policy: 'optional', recoveryKeySignIn: true, mode: 'plain', text: 'certificateOnlyWayUntilEncrypted' },
    { says: 'this Home offers no other way where it stores everything unencrypted', policy: 'plaintext_only', recoveryKeySignIn: true, mode: 'plain', text: 'certificateOnlyWayOffered' },
    { says: 'this Home offers no other way where recovery keys do not sign in', policy: 'optional', recoveryKeySignIn: false, mode: 'plain', text: 'certificateOnlyWayOffered' },
    { says: 'only the reason while the Account encryption is unknown', policy: 'optional', recoveryKeySignIn: true, mode: null, text: 'certificateLastLoginMethod' },
    { says: 'only the reason while the Home encryption choice is unknown', policy: null, recoveryKeySignIn: true, mode: 'plain', text: 'certificateLastLoginMethod' },
] as const)('says of a certificate that is the only way in: $says', async ({ policy, recoveryKeySignIn, mode, text }) => {
    const credentials = { token: createAccountTokenForTests('account-a', { currentAccount: true }) };
    const serverId = await homes.addHome({
        name: 'Studio', serverUrl: endpoint, serverIdentityId: 'srv_account_entry',
        accountId: 'account-a', credentials, currentAccount: true, accountEncryptionMode: 'plain',
    });
    const { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
    resetServerFeaturesClientForTests();
    if (policy) {
        const features = createRootLayoutFeaturesResponse({
            features: { encryption: { plaintextStorage: { enabled: true }, accountOptOut: { enabled: false } } },
            capabilities: { encryption: { storagePolicy: policy } },
        });
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    } else {
        homes.answer(serverId, '/v1/features', { status: 503, body: {} });
        homes.answer(serverId, '/v1/features/authenticated', { status: 503, body: {} });
    }
    const offer = (methodId: 'mtls' | 'key_challenge', action: 'login' | 'connect', mode: 'keyless' | 'keyed' | 'either', displayName: string) => ({
        kind: 'authenticate', methodId, action, mode, origin: 'home', presentation: { displayName },
    });
    homes.answer(serverId, `POST ${entryPath}`, { body: AuthEntryProjectionV1Schema.parse({
        v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
        actions: [
            offer('mtls', 'login', 'keyless', 'Certificate this Home offers'),
            offer('mtls', 'connect', 'either', 'Certificate this Home offers'),
            ...(recoveryKeySignIn ? [offer('key_challenge', 'login', 'keyed', 'Recovery key')] : []),
        ],
    }) });
    homes.answer(serverId, '/v1/account/profile', { body: AccountProfileSchema.parse({
        id: 'account-a',
        linkedProviders: [{ id: 'mtls', login: null, displayName: null, avatarUrl: null, profileUrl: null, showOnProfile: false }],
        linkedIdentityManagementV1: [{
            v: 1, providerId: 'mtls', descriptor: { displayName: 'Company certificate', iconHint: null, source: 'built_in' },
            managedBy: null, requiredByTeams: [], canDisconnect: false, disconnectReason: 'last_login_method',
            canPublishProfile: false, publishProfileReason: 'management_unavailable',
        }],
    }) });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    connection = await restoreServerAccountForTest({
        serverUrl: endpoint, serverIdentityId: 'srv_account_entry', credentials,
        request: async (input, init) => {
            const response = await homes.request(input, init);
            const url = new URL(String(input));
            return response.status === 404 ? createEmptyAccountBootstrapHttpResponse(url.pathname + url.search, init) ?? response : response;
        },
    });
    await vi.waitFor(() => expect(storage.getState().profile.linkedProviders?.map(provider => provider.id)).toEqual(['mtls']));
    const screen = await renderScreen(
        <InjectedAuthProvider credentials={credentials}>
            <AccountSignInSecuritySection
                homeName="Studio" credentials={credentials}
                security={mode ? { kind: 'ready', projection: AccountSecurityGetResponseV1Schema.parse({
                    v: 1, encryptionMode: mode, nativeEmail: null, password: { status: 'not_enrolled', revision: null },
                }) } : { kind: 'unavailable' }}
                profile={storage.getState().profile}
                applyProfile={storage.getState().applyProfile}
            />
        </InjectedAuthProvider>,
    );
    try {
        // The Home's own name for the certificate stands on the row once its answer is in use.
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Certificate this Home offers'));
        await flushHookEffects();
        expect(screen.getTextContent()).toContain(t(`settingsAccount.${text}`));
        expect(screen.findByTestId('settings-account-identity-mtls-add-another-way')).toBeNull();
    } finally {
        await screen.unmount();
    }
});
