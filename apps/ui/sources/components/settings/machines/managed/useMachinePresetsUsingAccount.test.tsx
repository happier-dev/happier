import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { renderHook } from '@/dev/testkit';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

import { useMachinePresetsMissingAccount } from './useMachinePresetsUsingAccount';

installApprovalCommonModuleMocks();
afterEach(() => { retireActiveServerAccountScopeLifetime(); resetRuntimeFetch(); vi.restoreAllMocks(); });

const ref = { service: { pluginId: 'custom.compute', localId: 'cloud' }, accountId: 'cloud-account' };
const preset = (id: string, owner: { kind: 'account'; accountId: string } | { kind: 'team'; teamId: string }, account: typeof ref | null) =>
    createPlainManagedMachinePresetFixture({ id, homeId: 'home', revision: 1, name: id, owner,
        launch: { provider: ref.service, schemaVersion: 1, name: 'Guest', choices: {},
            ...(account ? { credentials: [{ purpose: { consumer: ref.service, purpose: 'management' }, account }] } : {}) } }).opened;

it('follows the connected accounts, and never judges a Team preset by the reader\'s own accounts', async () => {
    const browserStorage = installLocalStorageMock();
    const browserLocks = installWebLockManagerMock();
    const initial = storage.getState();
    let hook: Readonly<{ unmount(): Promise<void> }> | undefined;
    try {
        const home = await upsertAndActivateServer({ serverUrl: 'https://presets-missing-account.test', scope: 'tab' });
        await setServerProfileIdentityForUrl(home.serverUrl, 'srv_presets_missing_account');
        await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, { token: createAccountTokenForTests('owner', { currentAccount: true }) });
        const scope = { serverId: home.id, accountId: 'owner' };
        storage.getState().activateProfileScope(scope);
        storage.getState().applyProfileForScope(scope, { ...profileDefaults, id: 'owner', connectedAccountsV4: [{ ref, displayName: 'Cloud', status: 'connected',
            authenticationModeId: 'manual', revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz',
            configurationReady: true, configurationRevision: null, scopes: [] }] });
        setRuntimeFetch(async () => Response.json({}));
        const presets = [preset('own', { kind: 'account', accountId: 'owner' }, ref), preset('no-account', { kind: 'account', accountId: 'owner' }, null),
            preset('team', { kind: 'team', teamId: 'team' }, ref)];
        const rendered = await renderHook(() => useMachinePresetsMissingAccount(home.id, presets), { flushOptions: { cycles: 30 } });
        hook = rendered;
        expect([...rendered.getCurrent()]).toEqual([]);
        await act(async () => storage.getState().applyProfileForScope(scope, { ...profileDefaults, id: 'owner' }));
        expect([...rendered.getCurrent()]).toEqual(['own']);
    } finally {
        await hook?.unmount();
        storage.setState({ profile: initial.profile, profileScope: initial.profileScope });
        browserLocks.restore(); browserStorage.restore();
    }
});
