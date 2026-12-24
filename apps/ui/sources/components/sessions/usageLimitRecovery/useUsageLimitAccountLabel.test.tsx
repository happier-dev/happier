import { afterEach, describe, expect, it, vi } from 'vitest';

import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderHook } from '@/dev/testkit';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { storage } from '@/sync/domains/state/storageStore';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

import { formatUsageLimitAccountLabel, useUsageLimitAccountLabel } from './useUsageLimitAccountLabel';

installApprovalCommonModuleMocks();
afterEach(() => { retireActiveServerAccountScopeLifetime(); resetRuntimeFetch(); vi.restoreAllMocks(); });

const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
/** The viewer's own Account: a pool "Everyday" with one account, "Work". */
const viewerProfile = { ...profileDefaults, id: 'viewer',
    connectedAccountsV4: [{ ref: { service, accountId: 'work' }, displayName: 'Work', status: 'connected' as const,
        authenticationModeId: 'manual', revisionSemantics: 'revisioned' as const, credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz',
        configurationReady: false, configurationRevision: null, scopes: [] }],
    connectedAccountGroupsV4: [{ ref: { service, groupId: 'main' }, displayName: 'Everyday', members: [], activeConnectedAccountId: 'work' }],
};
const limit = (connectedService: object | null) => ({ usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null,
    quotaScope: 'account', recoverability: 'wait', connectedService: connectedService && { serviceId: 'happier.agent.codex/openai-codex', ...connectedService } } }) as never;

describe('the account named on the usage-limit card', () => {
    it('tells same-named accounts apart by their identity', () => {
        expect(formatUsageLimitAccountLabel({ primaryLabel: 'Work', identityLabel: 'work@example.test', accessibilityLabel: '' }))
            .toBe('Work · work@example.test');
        expect(formatUsageLimitAccountLabel({ primaryLabel: 'Unavailable', targetMissing: true, accessibilityLabel: '' })).toBeNull();
    });

    it.each([
        { name: 'the failing account with its pool', limited: { profileId: 'work', groupId: 'main' }, viewerOwnsSession: true, label: 'Work · Everyday' },
        { name: 'the pool alone when the failing account is not known', limited: { profileId: null, groupId: 'main' }, viewerOwnsSession: true, label: 'Everyday' },
        { name: 'the pool alone when the account is gone', limited: { profileId: 'removed', groupId: 'main' }, viewerOwnsSession: true, label: 'Everyday' },
        { name: 'the pool alone when all its accounts are used up', limited: { profileId: 'work', groupId: 'main', groupExhausted: true }, viewerOwnsSession: true, label: 'Everyday' },
        { name: 'a single account', limited: { profileId: 'work', groupId: null }, viewerOwnsSession: true, label: 'Work' },
        { name: 'nothing when the limit names no account', limited: null, viewerOwnsSession: true, label: null },
        // Ids are chosen per Account, so a guest's own account or pool can carry the owner's id.
        { name: "nothing to a guest, whose own account and pool have the owner's ids", limited: { profileId: 'work', groupId: 'main' }, viewerOwnsSession: false, label: null },
        { name: "nothing to a guest, whose own account has the owner's id", limited: { profileId: 'work', groupId: null }, viewerOwnsSession: false, label: null },
    ])('names $name', async ({ limited, viewerOwnsSession, label }) => {
        const browserStorage = installLocalStorageMock();
        const browserLocks = installWebLockManagerMock();
        const initial = storage.getState();
        let hook: Readonly<{ unmount(): Promise<void> }> | undefined;
        try {
            const home = await upsertAndActivateServer({ serverUrl: 'https://limit-label.test', scope: 'tab' });
            await setServerProfileIdentityForUrl(home.serverUrl, 'srv_limit_label');
            await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id },
                { token: createAccountTokenForTests('viewer', { currentAccount: true }) });
            const scope = { serverId: home.id, accountId: 'viewer' };
            storage.getState().activateProfileScope(scope);
            storage.getState().applyProfileForScope(scope, viewerProfile as never);
            setRuntimeFetch(async () => Response.json({ error: 'not_found' }, { status: 404 }));
            const issue = limit(limited);
            const rendered = await renderHook(() => useUsageLimitAccountLabel(issue, home.id, viewerOwnsSession), { flushOptions: { cycles: 30 } });
            hook = rendered;
            expect(rendered.getCurrent()).toBe(label);
        } finally {
            await hook?.unmount();
            storage.setState({ profile: initial.profile, profileScope: initial.profileScope });
            browserLocks.restore(); browserStorage.restore();
        }
    });
});
