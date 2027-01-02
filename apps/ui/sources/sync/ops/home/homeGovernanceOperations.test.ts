import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred, homeAccountRowFixture, homeAdministrationEventFixture, homeGovernancePolicyProjectionFixture, homeSettingsProjectionFixture, standardCleanup } from '@/dev/testkit';
import { createManagedResourceDependencyFixture } from '@/dev/testkit/fixtures/managedResourceDependencyFixtures';
import { homeGovernanceProjectionFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';

// The native confirmation dialog is a user-interaction boundary; these cases accept the intent.
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ confirmResult: true }).module;
});

/**
 * The Home operation wrappers, through the path they actually take.
 *
 * Every wrapper names a canonical Action id and nothing else. The method, path
 * and result shape come from that id's row by way of the shared Action executor,
 * so these tests watch the network boundary: a wrapper pointed at the wrong id,
 * or a row whose transport moved, changes what arrives there and fails here.
 * Only the network and the device credential store are replaced.
 */

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
// Cold source transformation belongs to collection, before the first mutation.
await import('@/sync/ops/actions/defaultActionExecutor');
const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
// Cold source transformation is collection work, outside the contract's mutation deadline.
const homeOperations = await import('./homeGovernanceOperations');
const { getHomeGovernanceSnapshot } = await import('@/sync/store/home/governance/homeGovernanceSnapshots');

const GOVERNANCE_PATH = '/v1/home/governance/get';
const governanceScopes: Array<{ serverId: string; accountId: string }> = [];

async function operations() {
    return homeOperations;
}

async function addHome(): Promise<string> {
    const serverId = await harness.addHome({
        name: 'Home A',
        serverUrl: 'https://home-a.example',
        accountId: 'account-admin',
    });
    governanceScopes.push({ serverId, accountId: 'account-admin' });
    return serverId;
}

beforeEach(async () => {
    const { resetHomeGovernanceSnapshotsForTests } = await import(
        '@/sync/store/home/governance/homeGovernanceSnapshots'
    );
    const { resetHomeGovernanceEngineForTests } = await import(
        '@/sync/engine/home/governance/homeGovernanceEngine'
    );
    resetHomeGovernanceSnapshotsForTests();
    resetHomeGovernanceEngineForTests();
    resetServerFeaturesClientForTests();
    await harness.reset();
});

afterEach(async () => {
    // A successful mutation settles before its background revalidation. Drain
    // that real read before reset clears its single-flight registration and the
    // next case reuses this Home. Refused mutations still issue no revalidation.
    for (const scope of governanceScopes.splice(0)) {
        await waitForHomeGovernance(() => {
            const status = getHomeGovernanceSnapshot(scope)?.status;
            expect(status).not.toBe('loading');
            expect(status).not.toBe('refreshing');
        });
    }
    standardCleanup();
});

describe('home governance mutations', () => {
    it.each(['disable', 'delete', 'incomplete_delete'] as const)(
        'settles an acknowledged %s while the governance revalidation is pending',
        async (operation) => {
            const home = await addHome();
            const snapshots = await import('@/sync/store/home/governance/homeGovernanceSnapshots');
            snapshots.applyHomeGovernanceProjection({
                scope: { serverId: home, accountId: 'account-admin' },
                projection: homeGovernanceProjectionFixture(), observedAt: 1,
            });
            const refresh = createDeferred<void>();
            harness.answer(home, GOVERNANCE_PATH, {
                body: homeGovernanceProjectionFixture(), respondAfter: refresh.promise,
            });
            harness.answer(home, '/v1/home/accounts/disable', {
                body: homeAccountRowFixture('acc_target', { status: 'suspended' }),
            });
            const erasure = operation === 'incomplete_delete' ? { status: 'disabled_pending_completion' as const }
                : { status: 'deleted' as const, unconfirmedExternalSteps: [] };
            harness.answer(home, '/v1/home/accounts/delete', { body: erasure });
            const owner = await operations();
            const params = { scope: { serverId: home, accountId: 'account-admin' }, accountId: 'acc_target' };
            const receipt = operation === 'disable' ? owner.disableHomeAccount(params) : owner.deleteHomeAccount(params);
            let settled: unknown;
            void receipt.then(value => { settled = value; });
            try {
                await vi.waitFor(() => expect(settled).toEqual({
                    kind: operation === 'incomplete_delete' ? 'incomplete' : 'succeeded',
                    ...(operation === 'disable' ? {} : { erasure }),
                }));
                expect(harness.requestsFor(GOVERNANCE_PATH).length).toBeGreaterThan(0);
                expect(snapshots.getHomeGovernanceSnapshot({ serverId: home, accountId: 'account-admin' })?.stale).toBe(true);
            } finally {
                refresh.resolve();
                await receipt;
            }
        },
    );

    it('forwards the exact explicitly reviewed manual responsibility without replacing the Home or account operand', async () => {
        const home = await addHome();
        harness.answer(home, GOVERNANCE_PATH, { body: homeGovernanceProjectionFixture() });
        harness.answer(home, '/v1/home/accounts/delete', { body: { status: 'deleted', unconfirmedExternalSteps: [] } });
        const resource = createManagedResourceDependencyFixture();
        const managedResourceDispositions = [{ managedId: resource.managedId, expectedIntentRevision: resource.intentRevision,
            expectedAllocation: resource.allocation, expectedResource: resource.resource, expectedNativeOperationRef: resource.nativeOperationRef,
            expectedRecovery: resource.recovery, responsibility: 'manual' }] as const;
        const { deleteHomeAccount } = await operations();
        await expect(deleteHomeAccount({ scope: { serverId: home, accountId: 'account-admin' }, accountId: 'ada',
            managedResourceDispositions })).resolves.toEqual({ kind: 'succeeded',
            erasure: { status: 'deleted', unconfirmedExternalSteps: [] } });
        expect(harness.requestsFor('/v1/home/accounts/delete')[0]).toMatchObject({ serverId: home,
            input: { accountId: 'ada', managedResourceDispositions } });
    });

    it('keeps a deferred approval distinct from a committed Home mutation', async () => {
        const { classifyHomeGovernanceActionOutcome } = await operations();

        expect(classifyHomeGovernanceActionOutcome({
            ok: true,
            result: {
                kind: 'approval_request_created',
                artifactId: 'approval-home-1',
                actionId: 'home.policy.set',
            },
        })).toEqual({ kind: 'approval_pending', artifactId: 'approval-home-1' });
    });

    it('rejects an explicitly signed-out Home intent instead of mutating the focused Home', async () => {
        const homeA = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: null,
        });
        const homeB = await harness.addHome({
            name: 'Home B',
            serverUrl: 'https://home-b.example',
            accountId: 'account-admin',
        });
        const { storage } = await import('@/sync/domains/state/storage');
        storage.setState({ profileScope: { serverId: homeB, accountId: 'account-admin' } });
        harness.answer(homeB, '/v1/home/accounts/role/set', {
            body: homeAccountRowFixture('acc_target', { homeRole: 'admin' }),
        });

        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        await expect(createDefaultActionExecutor().execute(
            'home.accounts.role.set',
            { accountId: 'acc_target', homeRole: 'admin' },
            { surface: 'ui', serverId: homeA },
        )).resolves.toMatchObject({ ok: false, errorCode: 'action_home_signed_out' });
        expect(harness.requestsFor('/v1/home/accounts/role/set')).toEqual([]);
    });

    it('carries a role change to the exact Home over its own Action row transport', async () => {
        const home = await addHome();
        const focusedHome = await harness.addHome({
            name: 'Home B',
            serverUrl: 'https://home-b.example',
            accountId: 'account-admin',
        });
        const { storage } = await import('@/sync/domains/state/storage');
        storage.setState({ profileScope: { serverId: focusedHome, accountId: 'account-admin' } });
        harness.answer(home, '/v1/home/accounts/role/set', {
            body: homeAccountRowFixture('acc_target', { homeRole: 'admin' }),
        });

        const { setHomeAccountRole } = await operations();
        const outcome = await setHomeAccountRole({
            scope: { serverId: home, accountId: 'account-admin' },
            accountId: 'acc_target',
            homeRole: 'admin',
        });

        expect(outcome.kind).toBe('succeeded');
        const [request] = harness.requestsFor('/v1/home/accounts/role/set');
        expect(request?.serverId).toBe(home);
        expect(request?.input).toEqual({ accountId: 'acc_target', homeRole: 'admin' });
    });

    it('re-reads the same Home only after a change it actually accepted', async () => {
        const home = await addHome();
        // An administered Home: its eligibility admits the governance re-read.
        harness.answer(home, GOVERNANCE_PATH, { body: homeGovernanceProjectionFixture() });
        harness.answer(home, '/v1/home/accounts/disable', {
            body: homeAccountRowFixture('acc_target', { status: 'suspended' }),
        });

        const { disableHomeAccount } = await operations();
        await disableHomeAccount({
            scope: { serverId: home, accountId: 'account-admin' },
            accountId: 'acc_target',
        });

        // The refresh is the observable consequence of an accepted change.
        await vi.waitFor(() => expect(harness.requestsFor(GOVERNANCE_PATH).length).toBeGreaterThan(0));
    });

    it('does not re-read a Home that refused the change', async () => {
        const home = await addHome();
        harness.answer(home, '/v1/home/accounts/disable', {
            status: 403,
            body: { error: 'home_governance_forbidden' },
        });

        const { disableHomeAccount } = await operations();
        const outcome = await disableHomeAccount({
            scope: { serverId: home, accountId: 'account-admin' },
            accountId: 'acc_target',
        });

        expect(outcome).toEqual({
            kind: 'failed',
            failure: {
                kind: 'forbidden',
                retryable: false,
                code: 'home_governance_forbidden',
                details: { error: 'home_governance_forbidden' },
                httpStatus: 403,
                effectAttempted: false,
                requestId: expect.any(String),
            },
        });
        expect(harness.requestsFor(GOVERNANCE_PATH)).toHaveLength(0);
    });

    it('reports a Home with no such operation as unsupported rather than a generic failure', async () => {
        const home = await addHome();
        // This Home does not serve the operation: its router answers an unmatched route with a bare 404
        // (not a typed domain refusal such as `{ error: 'not_found' }`, which other domains publish).
        harness.answer(home, '/v1/home/accounts/enable', {
            status: 404, body: { message: 'Route POST:/v1/home/accounts/enable not found', error: 'Not Found', statusCode: 404 },
        });

        const { enableHomeAccount } = await operations();
        const outcome = await enableHomeAccount({
            scope: { serverId: home, accountId: 'account-admin' },
            accountId: 'acc_target',
        });

        expect(outcome.kind).toBe('failed');
        if (outcome.kind !== 'failed') throw new Error('unreachable');
        expect(outcome.failure.kind).toBe('unsupported');
        expect(outcome.failure.retryable).toBe(false);
    });

    it('keeps an unfinished erasure distinguishable from a completed one', async () => {
        const home = await addHome();
        // An administered Home: its eligibility admits the governance re-read.
        harness.answer(home, GOVERNANCE_PATH, { body: homeGovernanceProjectionFixture() });
        harness.answer(home, '/v1/home/accounts/delete', {
            body: { status: 'disabled_pending_completion' },
        });

        const { deleteHomeAccount } = await operations();
        const outcome = await deleteHomeAccount({
            scope: { serverId: home, accountId: 'account-admin' },
            accountId: 'acc_target',
        });

        expect(outcome.kind).toBe('incomplete');
        // Either answer means the Account's access is gone, so the Home moved.
        await vi.waitFor(() => expect(harness.requestsFor(GOVERNANCE_PATH).length).toBeGreaterThan(0));
    });

    it('reports a finished erasure as succeeded', async () => {
        const home = await addHome();
        harness.answer(home, '/v1/home/accounts/delete', { body: { status: 'deleted', unconfirmedExternalSteps: [] } });

        const { deleteHomeAccount } = await operations();
        const outcome = await deleteHomeAccount({
            scope: { serverId: home, accountId: 'account-admin' },
            accountId: 'acc_target',
        });

        expect(outcome.kind).toBe('succeeded');
    });

    it('sends both policy wrappers to the Home one policy mutation with its revision', async () => {
        const home = await addHome();
        harness.answer(home, '/v1/home/policy/set', { body: homeGovernancePolicyProjectionFixture() });

        const { setHomeTeamCreationPolicy, setHomeAuthenticationPolicies } = await operations();
        const scope = { serverId: home, accountId: 'account-admin' } as const;

        await setHomeTeamCreationPolicy({
            scope,
            expectedRevision: 4,
            teamCreationPolicy: 'self_service',
        });
        await setHomeAuthenticationPolicies({
            scope,
            expectedRevision: 7,
            teamProviderPolicy: {
                v: 1,
                allowedTeamProviderKinds: ['oidc', 'workos_sso'],
                teamJitAllowed: false,
                approvedGitHubEnterpriseOrigins: [],
            },
            identityNetworkPolicy: null,
        });

        const [teamCreation, authentication] = harness.requestsFor('/v1/home/policy/set');
        expect(teamCreation?.input).toEqual({
            expectedRevision: 4,
            teamCreationPolicy: 'self_service',
        });
        expect(authentication?.input).toEqual({
            expectedRevision: 7,
            teamProviderPolicy: {
                v: 1,
                allowedTeamProviderKinds: ['oidc', 'workos_sso'],
                teamJitAllowed: false,
                approvedGitHubEnterpriseOrigins: [],
            },
            identityNetworkPolicy: null,
        });
    });

    it('asks before resending a widening the Home refused, and resends the identical patch confirmed', async () => {
        const home = await addHome();
        harness.answer(home, '/v1/home/policy/set', {
            select: (input) => (input as { confirmWidening?: unknown }).confirmWidening === true
                ? { body: homeGovernancePolicyProjectionFixture() }
                : { status: 409, body: { error: 'home_policy_widening_unconfirmed' } },
        });
        const { setHomeAuthenticationPolicies } = await operations();
        const scope = { serverId: home, accountId: 'account-admin' } as const;
        const asked: string[] = [];

        const outcome = await setHomeAuthenticationPolicies({
            scope,
            expectedRevision: 3,
            authenticationPolicy: { v: 1, admission: 'self_service' },
            confirmWidening: async () => { asked.push('asked'); return true; },
        });

        expect(outcome.kind).toBe('succeeded');
        expect(asked).toEqual(['asked']);
        const [refused, confirmed] = harness.requestsFor('/v1/home/policy/set');
        expect(refused?.input).toEqual({ expectedRevision: 3, authenticationPolicy: { v: 1, admission: 'self_service' } });
        expect(confirmed?.input).toEqual({
            expectedRevision: 3,
            authenticationPolicy: { v: 1, admission: 'self_service' },
            confirmWidening: true,
        });
    });

    it('writes nothing more when the widening is declined, and never asks for a narrowing', async () => {
        const home = await addHome();
        harness.answer(home, '/v1/home/policy/set', {
            select: (input) => {
                const policy = (input as { authenticationPolicy?: { admission?: string } }).authenticationPolicy;
                return policy?.admission === 'closed'
                    ? { body: homeGovernancePolicyProjectionFixture() }
                    : { status: 409, body: { error: 'home_policy_widening_unconfirmed' } };
            },
        });
        const { setHomeAuthenticationPolicies } = await operations();
        const scope = { serverId: home, accountId: 'account-admin' } as const;
        let asked = 0;
        const confirmWidening = async () => { asked += 1; return false; };

        const declined = await setHomeAuthenticationPolicies({
            scope, expectedRevision: 3, authenticationPolicy: { v: 1, admission: 'self_service' }, confirmWidening,
        });
        expect(declined).toMatchObject({ kind: 'failed', failure: { code: 'home_policy_widening_unconfirmed' } });
        expect(harness.requestsFor('/v1/home/policy/set')).toHaveLength(1);

        const narrowed = await setHomeAuthenticationPolicies({
            scope, expectedRevision: 3, authenticationPolicy: { v: 1, admission: 'closed' }, confirmWidening,
        });
        expect(narrowed.kind).toBe('succeeded');
        expect(asked).toBe(1);
        expect(harness.requestsFor('/v1/home/policy/set')).toHaveLength(2);
    });

    it('answers a saved sign-in policy once the Home was read again, so the page never shows the old value in between', async () => {
        const home = await addHome();
        const reread = createDeferred<void>();
        harness.answer(home, '/v1/home/policy/set', { body: homeGovernancePolicyProjectionFixture() });
        harness.answer(home, GOVERNANCE_PATH, { body: homeGovernanceProjectionFixture(), respondAfter: reread.promise });
        const { setHomeAuthenticationPolicies } = await operations();
        const reads = harness.requestsFor(GOVERNANCE_PATH).length;
        let answered = false;
        const saving = setHomeAuthenticationPolicies({
            scope: { serverId: home, accountId: 'account-admin' },
            expectedRevision: 3, authenticationPolicy: { v: 1, admission: 'closed' },
        }).then((outcome) => { answered = true; return outcome; });
        await vi.waitFor(() => expect(harness.requestsFor(GOVERNANCE_PATH).length).toBeGreaterThan(reads));
        expect(answered).toBe(false);
        reread.resolve();
        await expect(saving).resolves.toEqual({ kind: 'succeeded' });
    });

    it('answers a saved sign-in policy as saved when reading the Home again fails', async () => {
        const home = await addHome();
        harness.answer(home, '/v1/home/policy/set', { body: homeGovernancePolicyProjectionFixture() });
        harness.answer(home, GOVERNANCE_PATH, { status: 503, body: { error: 'unavailable' } });
        const { setHomeAuthenticationPolicies } = await operations();
        await expect(setHomeAuthenticationPolicies({
            scope: { serverId: home, accountId: 'account-admin' },
            expectedRevision: 3, authenticationPolicy: { v: 1, admission: 'closed' },
        })).resolves.toEqual({ kind: 'succeeded' });
    });

    it('claims an ownerless Home with its code and re-reads the Home only once it was accepted', async () => {
        const home = await addHome();
        // An administered Home: its eligibility admits the governance re-read.
        harness.answer(home, GOVERNANCE_PATH, { body: homeGovernanceProjectionFixture() });
        const { claimHomeWithCode } = await operations();
        const scope = { serverId: home, accountId: 'account-admin' } as const;

        harness.answer(home, '/v1/home/governance/claim', { status: 403, body: { error: 'home_claim_refused' } });
        const refusedReads = harness.requestsFor(GOVERNANCE_PATH).length;
        const refused = await claimHomeWithCode({ scope, code: 'ABCD' });
        expect(refused).toMatchObject({ kind: 'failed', failure: { code: 'home_claim_refused' } });
        expect(harness.requestsFor(GOVERNANCE_PATH)).toHaveLength(refusedReads);

        harness.answer(home, '/v1/home/governance/claim', { body: { status: 'claimed' } });
        const claimed = await claimHomeWithCode({ scope, code: 'ABCD' });
        expect(claimed.kind).toBe('succeeded');
        expect(harness.requestsFor('/v1/home/governance/claim').at(-1)?.input).toEqual({ code: 'ABCD' });
        await vi.waitFor(() => expect(harness.requestsFor(GOVERNANCE_PATH).length).toBeGreaterThan(refusedReads));
    });

    it('reads a People page without re-reading the viewer own capabilities', async () => {
        const home = await addHome();
        harness.answer(home, '/v1/home/accounts/list', {
            body: { items: [], nextCursor: null },
        });

        const { listHomeAccounts } = await operations();
        const outcome = await listHomeAccounts({
            scope: { serverId: home, accountId: 'account-admin' },
            cursor: 'cur_2',
        });

        expect(outcome.kind).toBe('succeeded');
        expect(harness.requestsFor('/v1/home/accounts/list')[0]?.input).toEqual({ cursor: 'cur_2' });
        // A list page moving does not mean the viewer's capabilities did.
        expect(harness.requestsFor(GOVERNANCE_PATH)).toHaveLength(0);
    });

    it('searches the Home scope explicitly so managing one Team cannot widen the lookup', async () => {
        const home = await addHome();
        harness.answer(home, '/v1/home/accounts/search', { body: { accounts: [] } });

        const { searchHomeAccounts } = await operations();
        const outcome = await searchHomeAccounts({
            scope: { serverId: home, accountId: 'account-admin' },
            query: '  ada  ',
        });

        expect(outcome.kind).toBe('succeeded');
        expect(harness.requestsFor('/v1/home/accounts/search')[0]?.input).toEqual({
            query: 'ada',
            scope: { kind: 'home' },
        });
    });

    it('rejects an answer that does not satisfy the read contract', async () => {
        const home = await addHome();
        harness.answer(home, '/v1/home/accounts/list', { body: { items: 'not-a-list' } });

        const { listHomeAccounts } = await operations();
        const outcome = await listHomeAccounts({
            scope: { serverId: home, accountId: 'account-admin' },
        });

        expect(outcome.kind).toBe('failed');
        if (outcome.kind !== 'failed') throw new Error('unreachable');
        expect(outcome.failure.kind).toBe('invalid');
    });
});

describe('home settings, mail delivery and audit', () => {
    it('refreshes the exact Home public presentation after a live settings write despite a warm features cache', async () => {
        const home = await addHome();
        const other = await harness.addHome({ name: 'Home B', serverUrl: 'https://home-b.example', accountId: 'account-b', active: true });
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { primeServerFeaturesSnapshot, getCachedServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const features = (displayName: string) => ({ ...createRootLayoutFeaturesResponse(), homePresentation: { v: 1 as const, displayName } });
        primeServerFeaturesSnapshot({ serverId: home, snapshot: { status: 'ready', features: features('Acme') } });
        primeServerFeaturesSnapshot({ serverId: other, snapshot: { status: 'ready', features: features('Other') } });
        harness.answer(home, '/v1/home/settings/set', { body: homeSettingsProjectionFixture({ revision: 4 }) });
        for (const path of ['/v1/features', '/v1/features/authenticated']) harness.answer(home, path, { body: features('Studio') });
        const { setHomeSettings } = await operations();
        const outcome = await setHomeSettings({ scope: { serverId: home, accountId: 'account-admin' }, expectedRevision: 3,
            values: { HAPPIER_HOME_DISPLAY_NAME: 'Studio' } });
        expect(outcome.kind).toBe('succeeded');
        await vi.waitFor(() => expect(getCachedServerFeaturesSnapshot({ serverId: home })).toMatchObject({
            status: 'ready', features: { homePresentation: { displayName: 'Studio' } },
        }));
        expect(getCachedServerFeaturesSnapshot({ serverId: other })).toMatchObject({
            status: 'ready', features: { homePresentation: { displayName: 'Other' } },
        });
    });

    it('shows the saved retention policy in an open and a reopened Home page while another Home keeps its own', async () => {
        const home = await addHome();
        const other = await harness.addHome({ name: 'Home B', serverUrl: 'https://home-b.example', accountId: 'account-b', active: true });
        const { renderHook } = await import('@/dev/testkit');
        const { resetServerRetentionPolicyClientForTests } = await import('@/sync/api/capabilities/serverRetentionPolicyClient');
        const { useServerRetentionPolicy } = await import('@/hooks/server/useServerRetentionPolicy');
        resetServerRetentionPolicyClientForTests();
        const answerPolicy = (serverId: string, days: number) => harness.answer(serverId, '/v2/retention-policy', { body: {
            version: 2, enabled: true, complete: true, domains: [{ id: 'toolOutputs', policy: { mode: 'delete_older_than', days } }],
        } });
        const shows = (days: number) => ({ status: 'ready', policy: { domains: [{ id: 'toolOutputs', policy: { days } }] } });
        answerPolicy(home, 30);
        answerPolicy(other, 60);
        const open = await renderHook(() => useServerRetentionPolicy(home));
        const otherPage = await renderHook(() => useServerRetentionPolicy(other));
        const closed = await renderHook(() => useServerRetentionPolicy(home));
        await vi.waitFor(() => {
            expect(open.getCurrent()).toMatchObject(shows(30));
            expect(otherPage.getCurrent()).toMatchObject(shows(60));
        });
        await closed.unmount();

        answerPolicy(home, 7);
        harness.answer(home, '/v1/home/settings/set', { body: homeSettingsProjectionFixture({ revision: 4 }) });
        const { setHomeSettings } = await operations();
        const outcome = await setHomeSettings({ scope: { serverId: home, accountId: 'account-admin' }, expectedRevision: 3,
            values: { HAPPIER_RETENTION_TOOL_OUTPUTS_DAYS: 7 } });
        expect(outcome.kind).toBe('succeeded');

        await vi.waitFor(() => expect(open.getCurrent()).toMatchObject(shows(7)));
        const reopened = await renderHook(() => useServerRetentionPolicy(home));
        await vi.waitFor(() => expect(reopened.getCurrent()).toMatchObject(shows(7)));
        expect(otherPage.getCurrent()).toMatchObject(shows(60));
        expect(harness.requestsFor('/v2/retention-policy').filter(request => request.serverId === other)).toHaveLength(1);
        for (const page of [open, otherPage, reopened]) await page.unmount();
    });

    it('writes settings against the read revision and returns the Home projection without re-reading governance', async () => {
        const home = await addHome();
        const saved = homeSettingsProjectionFixture({ revision: 4 });
        harness.answer(home, '/v1/home/settings/set', { body: saved });

        const { setHomeSettings } = await operations();
        const outcome = await setHomeSettings({
            scope: { serverId: home, accountId: 'account-admin' },
            expectedRevision: 3,
            values: { HAPPIER_AUTH_EMAIL_SMTP_HOST: 'smtp.example.org', HAPPIER_AUTH_EMAIL_SMTP_PORT: null },
            secrets: { HAPPIER_AUTH_EMAIL_SMTP_PASSWORD: { replace: 'hunter2' } },
        });

        expect(outcome).toEqual({ kind: 'succeeded', value: saved });
        expect(harness.requestsFor('/v1/home/settings/set')[0]?.input).toEqual({
            expectedRevision: 3,
            values: { HAPPIER_AUTH_EMAIL_SMTP_HOST: 'smtp.example.org', HAPPIER_AUTH_EMAIL_SMTP_PORT: null },
            secrets: { HAPPIER_AUTH_EMAIL_SMTP_PASSWORD: { replace: 'hunter2' } },
        });
        // Settings are not part of the viewer's governance projection.
        expect(harness.requestsFor(GOVERNANCE_PATH)).toHaveLength(0);
    });

    it('names the refused key and reason when the Home rejects a settings value', async () => {
        const home = await addHome();
        harness.answer(home, '/v1/home/settings/set', {
            status: 400,
            body: { error: 'home_settings_invalid', key: 'HAPPIER_AUTH_EMAIL_SMTP_PORT', reason: 'out_of_bounds' },
        });

        const { setHomeSettings, readHomeSettingsInvalidFailure } = await operations();
        const outcome = await setHomeSettings({
            scope: { serverId: home, accountId: 'account-admin' },
            expectedRevision: 3,
            values: { HAPPIER_AUTH_EMAIL_SMTP_PORT: 70000 },
        });

        expect(outcome.kind).toBe('failed');
        if (outcome.kind !== 'failed') throw new Error('unreachable');
        expect(readHomeSettingsInvalidFailure(outcome.failure)).toEqual({
            key: 'HAPPIER_AUTH_EMAIL_SMTP_PORT',
            reason: 'out_of_bounds',
        });
    });

    it('reports a stale settings revision as the Home conflict code', async () => {
        const home = await addHome();
        harness.answer(home, '/v1/home/settings/set', {
            status: 409,
            body: { error: 'home_settings_revision_conflict' },
        });

        const { setHomeSettings, readHomeSettingsInvalidFailure } = await operations();
        const outcome = await setHomeSettings({
            scope: { serverId: home, accountId: 'account-admin' },
            expectedRevision: 1,
            values: { HAPPIER_AUTH_EMAIL_FROM_NAME: 'Acme' },
        });

        expect(outcome.kind).toBe('failed');
        if (outcome.kind !== 'failed') throw new Error('unreachable');
        expect(outcome.failure.code).toBe('home_settings_revision_conflict');
        expect(readHomeSettingsInvalidFailure(outcome.failure)).toBeNull();
    });

    it('reads settings and mail readiness from the exact Home', async () => {
        const home = await addHome();
        harness.answer(home, '/v1/home/settings/get', { body: homeSettingsProjectionFixture() });
        harness.answer(home, '/v1/home/mail-delivery/get', {
            body: { transportConfigured: true, linkTargetBuildable: false, linkOrigin: null, ready: false, passwordUnreadable: false },
        });

        const { getHomeSettings, getHomeMailDelivery } = await operations();
        const scope = { serverId: home, accountId: 'account-admin' } as const;
        const settings = await getHomeSettings({ scope });
        const readiness = await getHomeMailDelivery({ scope });

        expect(settings.kind === 'succeeded' ? settings.value.revision : null).toBe(3);
        expect(readiness).toEqual({
            kind: 'succeeded',
            value: { transportConfigured: true, linkTargetBuildable: false, linkOrigin: null, ready: false, passwordUnreadable: false },
        });
        expect(harness.requestsFor('/v1/home/settings/get')[0]?.serverId).toBe(home);
    });

    it('carries a failed test send as its class only', async () => {
        const home = await addHome();
        harness.answer(home, '/v1/home/mail-delivery/test', {
            body: { status: 'failed', reason: 'transport_failed' },
        });

        const { sendHomeTestEmail } = await operations();
        const outcome = await sendHomeTestEmail({
            scope: { serverId: home, accountId: 'account-admin' },
            to: '  ada@example.com ',
        });

        expect(outcome).toEqual({ kind: 'succeeded', value: { status: 'failed', reason: 'transport_failed' } });
        expect(harness.requestsFor('/v1/home/mail-delivery/test')[0]?.input).toEqual({ to: 'ada@example.com' });
    });

    it('runs a retention dry run on the exact Home and returns its per-domain counts', async () => {
        const home = await addHome();
        const result = {
            ranAt: '2026-09-27T10:42:00.000Z',
            byDomain: { sessions: { wouldDelete: 1204, candidatesExamined: 5000, stopReason: 'time_budget' } },
        };
        harness.answer(home, '/v1/home/retention/dry-run', { body: result });

        const { runHomeRetentionDryRun } = await operations();
        const outcome = await runHomeRetentionDryRun({ scope: { serverId: home, accountId: 'account-admin' } });

        expect(outcome).toEqual({ kind: 'succeeded', value: result });
        expect(harness.requestsFor('/v1/home/retention/dry-run')[0]?.input).toEqual({});
        expect(harness.requestsFor('/v1/home/retention/dry-run')[0]?.serverId).toBe(home);
    });

    it('carries a sweep that holds the lock as the Home conflict code', async () => {
        const home = await addHome();
        harness.answer(home, '/v1/home/retention/dry-run', {
            status: 409,
            body: { error: 'retention_sweep_in_progress' },
        });

        const { runHomeRetentionDryRun } = await operations();
        const outcome = await runHomeRetentionDryRun({ scope: { serverId: home, accountId: 'account-admin' } });

        expect(outcome.kind).toBe('failed');
        if (outcome.kind !== 'failed') throw new Error('unreachable');
        expect(outcome.failure.code).toBe('retention_sweep_in_progress');
    });

    it('pages the audit trail with the Home cursor', async () => {
        const home = await addHome();
        const event = homeAdministrationEventFixture({ id: 'evt-1', action: 'home.owner.claim', summary: {} });
        harness.answer(home, '/v1/home/audit/list', { body: { items: [event], nextCursor: 'cur-2' } });

        const { listHomeAudit } = await operations();
        const outcome = await listHomeAudit({
            scope: { serverId: home, accountId: 'account-admin' },
            cursor: 'cur-1',
        });

        expect(outcome).toEqual({ kind: 'succeeded', value: { items: [event], nextCursor: 'cur-2' } });
        expect(harness.requestsFor('/v1/home/audit/list')[0]?.input).toEqual({ cursor: 'cur-1' });
    });
});

it('saves a WorkOS key through its Home Broker and opens only the portal answer for each originating press', async () => {
    const { Platform } = await import('react-native');
    const { installLocalStorageMock } = await import('@/auth/storage/tokenStorage.web.testHelpers');
    const appConfig = await import('@/sync/runtime/appConfig');
    const { encodeBase64, decodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
    const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const { openXWingBoxV1WithPortableKem } = await import('@happier-dev/protocol/crypto/xWingBoxV1');
    const { BrokerScopedEntrySubmissionV1Schema, computeBrokerEntryDigestV1, createBrokerEntrySealContextV1,
        createBrokerEntrySigningInputV1, createBrokerPressSigningInputV1, verifyBrokerOwnerSignatureV1,
        BrokerJobV1Schema, HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_JOBS_PATH_V1 }
        = await import('@happier-dev/protocol/broker/brokerJobV1');
    const { BrokerPermissionAdmissionV1Schema, computeBrokerPermissionDigestV1, createBrokerPermissionSigningInputV1,
        HOME_BROKER_PERMISSIONS_PATH_V1 } = await import('@happier-dev/protocol/broker/brokerPermissionV1');
    const previousPlatform = Platform.OS;
    const browserStorage = installLocalStorageMock();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    const homeId = 'srv_workos_operator';
    const accountId = 'account-admin';
    const serverUrl = 'https://workos-home.test';
    const brokerId = 'workos-broker';
    const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(59));
    const keyId = 'fixture-workos-wrapping-key';
    const clientId = 'client_in_this_form';
    const apiKey = 'sk_app_form_only';
    const brokerPin = {
        v: 1 as const, brokerId, homeId, homeOrigin: serverUrl, callbackUrl: 'https://workos-broker.test/v1/broker/oauth/callback',
        appCallbackUrl: 'https://app.test/oauth/connected-account/callback', proofLifetimeMs: 55_000,
        wrappingKey: { keyId, publicKey: encodeBase64(recipient.publicKey, 'base64url') },
    };
    // Only an installed App signs for an Account; this test runs in no App at all.
    const installed = vi.spyOn(await import('@/sync/runtime/installedBrokerClient'), 'readInstalledBrokerClient').mockReturnValue('desktop');
    const config = vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ happierCloudBrokerPin: brokerPin });
    try {
        const serverId = await harness.addHome({ name: 'WorkOS Home', serverUrl, accountId,
            currentAccount: true, accountEncryptionMode: 'plain', serverIdentityId: homeId, teamsEnabled: true });
        const scope = { serverId, accountId };
        type Entry = ReturnType<typeof BrokerScopedEntrySubmissionV1Schema.parse>;
        type Enrollment = Extract<ReturnType<typeof BrokerPermissionAdmissionV1Schema.parse>, { scopedPermission: object }>;
        const trace: {
            submitted?: Entry;
            granted?: Enrollment;
            pressed?: ReturnType<typeof BrokerJobV1Schema.parse>;
        } = {};
        const settingsBefore = { ...homeSettingsProjectionFixture(), workosBroker: { binding: null } };
        let settingsAfter: unknown = settingsBefore;
        harness.answer(serverId, '/v1/home/settings/get', { select: () => ({ body: settingsAfter }) });
        harness.answer(serverId, `POST ${HOME_BROKER_ENTRIES_PATH_V1}`, { select: (input) => {
            const submitted = BrokerScopedEntrySubmissionV1Schema.parse(input);
            trace.submitted = submitted;
            return { body: { ok: true, entryDigest: computeBrokerEntryDigestV1(submitted.entry) } };
        } });
        harness.answer(serverId, `POST ${HOME_BROKER_PERMISSIONS_PATH_V1}`, { select: (input) => {
            const request = BrokerPermissionAdmissionV1Schema.parse(input);
            if (!('scopedPermission' in request)) throw new Error('Expected the Home standing permission');
            trace.granted = request;
            return { body: { ok: true, permissionId: request.scopedPermission.permissionId,
                permissionDigest: computeBrokerPermissionDigestV1(request.scopedPermission) } };
        } });
        harness.answer(serverId, `POST ${HOME_BROKER_JOBS_PATH_V1}`, { select: (input) => {
            trace.pressed = BrokerJobV1Schema.parse(input);
            if (!trace.granted) throw new Error('Activation requires a standing permission');
            const permission = trace.granted.scopedPermission;
            const binding = { clientId, homeId, brokerId, entryDigest: permission.entryDigest,
                permissionId: permission.permissionId, permissionDigest: computeBrokerPermissionDigestV1(permission) };
            settingsAfter = { ...settingsBefore, revision: 4, workosBroker: { binding } };
            return { body: { ok: true, result: binding } };
        } });
        const outcome = await homeOperations.setHomeSettings({ scope, expectedRevision: settingsBefore.revision,
            currentSettings: settingsBefore, values: { WORKOS_CLIENT_ID: clientId }, secrets: { WORKOS_API_KEY: { replace: apiKey } },
        });
        expect(outcome).toEqual({ kind: 'succeeded', value: settingsAfter });
        expect(harness.requestsFor('/v1/home/settings/set')).toHaveLength(0);
        const { submitted, granted, pressed } = trace;
        if (!submitted || !granted || !pressed) throw new Error('Expected enrollment, permission, and activation');
        const { entry, signature, sealedSecret } = submitted;
        if (!sealedSecret) throw new Error('Expected the sealed WorkOS key');
        const header = { ...entry };
        const { sealedSecretDigest: _sealedDigest, ...sealingHeader } = header;
        const plaintext = await openXWingBoxV1WithPortableKem({
            envelope: decodeBase64(sealedSecret.ciphertext, 'base64url'), recipient,
            purpose: 'private-deployment-broker', context: createBrokerEntrySealContextV1(sealingHeader, keyId),
        });
        expect(JSON.parse(new TextDecoder().decode(plaintext ?? undefined))).toEqual({
            credentialValues: { apiKey }, configurationValues: {},
        });
        expect(entry).toMatchObject({ brokerId, homeId, owner: { kind: 'home' }, settings: { clientId } });
        expect(await verifyBrokerOwnerSignatureV1(entry.ownerSigningPublicKey, signature, createBrokerEntrySigningInputV1(entry))).toBe(true);
        const permission = granted.scopedPermission;
        expect(permission).toMatchObject({ owner: { kind: 'home' }, entryDigest: computeBrokerEntryDigestV1(entry) });
        expect(await verifyBrokerOwnerSignatureV1(entry.ownerSigningPublicKey, granted.signature, createBrokerPermissionSigningInputV1(permission))).toBe(true);
        expect(pressed).toMatchObject({ input: { owner: { kind: 'home' },
            permissionId: permission.permissionId, permissionDigest: computeBrokerPermissionDigestV1(permission),
        }, press: { request: { requester: { accountId, sessionId: null }, entries: [{ entryDigest: permission.entryDigest }] } } });
        expect(await verifyBrokerOwnerSignatureV1(entry.ownerSigningPublicKey, pressed.press.signature,
            createBrokerPressSigningInputV1(pressed.press.request))).toBe(true);

        const { createIdentityAdministrationClient } = await import('@/components/settings/teams/identity/identityAdministrationClient');
        const { createWorkosPortalOperandContext, WORKOS_BROKER_ACTIONS, WORKOS_BROKER_SIGN_IN_MODE, WORKOS_PORTAL_ANSWER } = await import('@happier-dev/protocol/teams');
        const { sealBrokerAnswerV1 } = await import('@happier-dev/protocol/broker/brokerOAuthV1');
        const { openXWingBoxV1 } = await import('@happier-dev/protocol/crypto/xWingBoxV1');
        const { loadXWingDraft11 } = await import('@happier-dev/protocol/crypto/xWingDraft11');
        const { z } = await import('zod/mini');
        const kem = await loadXWingDraft11();
        const portalPath = '/v1/home/identity/workos/admin-portal-link/create';
        const url = 'https://workos.example/portal/admin';
        const connectionId = 'company-sign-in';
        const operationIds = new Set<string>();
        let previousSealedAnswer: string | undefined;
        harness.answer(serverId, portalPath, { select: (input) => {
            const { brokerJob } = z.object({ brokerJob: BrokerJobV1Schema }).parse(input);
            const { operationId, actionId } = brokerJob.press.request;
            expect(actionId).toBe(WORKOS_BROKER_ACTIONS.setupHome);
            expect(operationIds.has(operationId)).toBe(false);
            operationIds.add(operationId);
            const { operand } = z.object({ operand: z.object({ keyId: z.string(), ciphertext: z.string() }) }).parse(brokerJob.input);
            const opened = openXWingBoxV1({
                kem, recipient, purpose: 'private-deployment-broker', envelope: decodeBase64(operand.ciphertext, 'base64url'),
                context: createWorkosPortalOperandContext(operationId, keyId),
            });
            if (!opened) throw new Error('Expected the signed press to bind the sealed portal operand');
            const { answerKey, returnUrl } = z.strictObject({ answerKey: z.string(), returnUrl: z.string() })
                .parse(JSON.parse(new TextDecoder().decode(opened)));
            expect(returnUrl).toBe('https://app.test/settings/home/srv_workos_operator/sign-in-providers/connections/company-sign-in?purpose=workos_admin_portal');
            expect(JSON.stringify(input)).not.toContain(answerKey);
            expect(JSON.stringify(input)).not.toContain(returnUrl);
            const sealedAnswer = previousSealedAnswer ?? sealBrokerAnswerV1(
                decodeBase64(answerKey, 'base64url'), operationId, WORKOS_PORTAL_ANSWER, { url },
                (length) => new Uint8Array(length).fill(7),
            );
            previousSealedAnswer = sealedAnswer;
            return { body: { sealedAnswer } };
        } });
        const client = createIdentityAdministrationClient(scope);
        if (outcome.kind !== 'succeeded' || !outcome.value.workosBroker?.binding) throw new Error('Expected the Home’s active binding');
        const projection = { displayName: 'Acme', binding: {
            owner: { kind: 'home' as const }, platform: outcome.value.workosBroker.binding, organization: null,
            webappBaseUrl: 'https://app.test',
        } };
        const intent = { v: 1 as const, teamId: null, connectionId, intent: 'sso' as const };
        await expect(client.executeWorkosAdminPortal(intent, projection)).resolves.toEqual({ ok: true, value: { url } });
        await expect(client.executeWorkosAdminPortal(intent, projection)).resolves.toEqual({
            ok: false, failure: { code: 'workos_portal_link_lost', retryable: true },
        });
        expect(operationIds.size).toBe(2);

        const linkedOrganization = {
            setupOperationId: 'original-organization-press', organizationId: 'org_original',
        };
        const homeBinding = { ...projection.binding, organization: linkedOrganization, entryDigest: permission.entryDigest };
        const removalPath = '/v1/home/identity/connections/remove';
        harness.answer(serverId, removalPath, { body: { outcome: 'removed' } });
        await expect(client.execute('teams.identity.connections.remove', {
            v: 1, teamId: null, connectionId, expectedRevision: 3,
        }, { workosBinding: homeBinding, workosRemovalConnectionId: 'sso-selected' }))
            .resolves.toEqual({ ok: true, value: { outcome: 'removed' } });
        const removal = z.object({ brokerJob: BrokerJobV1Schema }).parse(harness.requestsFor(removalPath).at(-1)?.input).brokerJob;
        expect(removal).toMatchObject({
            input: { owner: { kind: 'home' }, ...linkedOrganization, connectionId: 'sso-selected' },
            press: { request: { actionId: WORKOS_BROKER_ACTIONS.deleteConnection, entries: [{ entryDigest: permission.entryDigest }] } },
        });
        expect(await verifyBrokerOwnerSignatureV1(entry.ownerSigningPublicKey, removal.press.signature,
            createBrokerPressSigningInputV1(removal.press.request))).toBe(true);

        const selectionPath = '/v1/home/identity/workos/connection/set';
        const signInReturnUrl = `${serverUrl}/v1/oauth/company-provider/callback`;
        harness.answer(serverId, selectionPath, { body: {
            connection: {
                v: 1, id: connectionId, teamId: null,
                provider: { id: 'company-provider', kind: 'workos_sso', displayName: 'Acme' },
                settings: { v: 1, kind: 'workos_sso' },
                externalReference: { v: 1, kind: 'workos_sso', organizationId: 'org_original', connectionId: 'sso-selected' },
                enabled: false, state: 'disabled', firstEnabledAt: null, revision: 3,
                allowedActions: [], lastObservation: null, lastSuccessfulTest: null, createdAt: 1, updatedAt: 3,
            },
        } });
        await expect(client.execute('teams.identity.workos.connection.set', {
            v: 1, teamId: null, connectionId, expectedRevision: 2, workosConnectionId: 'sso-selected',
        }, { workosBinding: { ...homeBinding, operatorEntryDigest: permission.entryDigest, signInReturnUrl } })).resolves.toMatchObject({ ok: true, value: { connection: { revision: 3 } } });
        const selected = z.object({ brokerJob: BrokerJobV1Schema }).parse(harness.requestsFor(selectionPath).at(-1)?.input).brokerJob;
        expect(selected).toMatchObject({
            input: { owner: { kind: 'home' }, ...linkedOrganization, connectionId: 'sso-selected' },
            press: { request: { actionId: WORKOS_BROKER_ACTIONS.bindConnection, entries: [{ entryDigest: permission.entryDigest }] } },
        });
        expect(await verifyBrokerOwnerSignatureV1(entry.ownerSigningPublicKey, selected.press.signature,
            createBrokerPressSigningInputV1(selected.press.request))).toBe(true);
        const signInEntry = trace.submitted;
        const signInGrant = trace.granted;
        if (!signInEntry || !signInGrant) throw new Error('Expected the signed sign-in enrollment and its scoped permission');
        const signInBinding = { ...linkedOrganization, bindOperationId: selected.press.request.operationId,
            operatorEntryDigest: permission.entryDigest, connectionId: 'sso-selected' };
        expect(signInEntry.entry).toMatchObject({
            owner: { kind: 'home' }, authenticationModeId: WORKOS_BROKER_SIGN_IN_MODE,
            settings: {
                signIn: { [WORKOS_BROKER_ACTIONS.signIn]: { binding: signInBinding, returnUrl: signInReturnUrl } },
                operator: { permissionId: permission.permissionId, permissionDigest: computeBrokerPermissionDigestV1(permission),
                    entryDigest: permission.entryDigest },
            },
        });
        const signInEntryDigest = computeBrokerEntryDigestV1(signInEntry.entry);
        expect(signInGrant.scopedPermission).toMatchObject({ entryDigest: signInEntryDigest,
            actions: [WORKOS_BROKER_ACTIONS.signIn], owner: { kind: 'home' } });
        expect(selected.input).toMatchObject({ signIn: { entryDigest: signInEntryDigest,
            permissionId: signInGrant.scopedPermission.permissionId,
            permissionDigest: computeBrokerPermissionDigestV1(signInGrant.scopedPermission), binding: signInBinding } });
        expect(await verifyBrokerOwnerSignatureV1(entry.ownerSigningPublicKey, signInEntry.signature,
            createBrokerEntrySigningInputV1(signInEntry.entry))).toBe(true);
        expect(await verifyBrokerOwnerSignatureV1(entry.ownerSigningPublicKey, signInGrant.signature,
            createBrokerPermissionSigningInputV1(signInGrant.scopedPermission))).toBe(true);

        const teamId = 'team-workos-signed-selection';
        const directoryPath = `/v1/teams/${teamId}/directory-sources`;
        const directoryBinding = { ...homeBinding, owner: { kind: 'team' as const, teamId },
            entryDigest: encodeBase64(new Uint8Array(32).fill(41), 'base64url') };
        const directoryInput = { v: 1 as const, teamId, kind: 'workos_directory' as const,
            displayName: 'Engineering', teamIdentityConnectionId: 'team-identity', workosDirectoryId: 'directory-selected' };
        harness.answer(serverId, directoryPath, { body: {
            v: 1, id: 'new-directory', teamId, kind: 'workos_directory', displayName: 'Engineering',
            state: 'active', allowedActions: [], error: null,
            sync: { mode: 'events_and_full', attempt: 'succeeded', freshness: 'fresh', lastAttemptAt: null,
                lastSuccessAt: null, lastFullReconcileAt: null, nextScheduledAt: null },
        } });
        await expect(client.executeDirectory('teams.directory.sources.create', directoryInput, {
            workosBinding: { ...directoryBinding, owner: { kind: 'team', teamId: 'another-team' } },
        })).resolves.toMatchObject({ ok: false, failure: { code: 'workos_organization_link_required' } });
        expect(harness.requestsFor(directoryPath)).toHaveLength(0);
        await expect(client.executeDirectory('teams.directory.sources.create', directoryInput, { workosBinding: directoryBinding }))
            .resolves.toMatchObject({ ok: true, value: { id: 'new-directory' } });
        const selectedDirectory = z.object({ brokerJob: BrokerJobV1Schema })
            .parse(harness.requestsFor(directoryPath).at(-1)?.input).brokerJob;
        expect(selectedDirectory).toMatchObject({
            input: { owner: directoryBinding.owner, ...linkedOrganization, directoryId: 'directory-selected' },
            press: { request: { actionId: WORKOS_BROKER_ACTIONS.bindDirectory, entries: [{ entryDigest: directoryBinding.entryDigest }] } },
        });
        expect(await verifyBrokerOwnerSignatureV1(entry.ownerSigningPublicKey, selectedDirectory.press.signature,
            createBrokerPressSigningInputV1(selectedDirectory.press.request))).toBe(true);

        await expect(client.executeDirectory('teams.directory.sources.create', directoryInput, { workosBinding: homeBinding }))
            .resolves.toMatchObject({ ok: true, value: { id: 'new-directory' } });
        const sharedHomeDirectory = z.object({ brokerJob: BrokerJobV1Schema })
            .parse(harness.requestsFor(directoryPath).at(-1)?.input).brokerJob;
        expect(sharedHomeDirectory).toMatchObject({
            input: { owner: { kind: 'home' }, ...linkedOrganization, directoryId: 'directory-selected' },
            press: { request: { actionId: WORKOS_BROKER_ACTIONS.bindDirectory, entries: [{ entryDigest: permission.entryDigest }] } },
        });

        if (outcome.kind !== 'succeeded') throw new Error('Expected the Home WorkOS binding');
        for (const appPin of [undefined, { ...brokerPin, homeOrigin: 'https://other-home.test' }]) {
            config.mockReturnValue({ happierCloudBrokerPin: appPin });
            await expect(homeOperations.setHomeSettings({ scope, expectedRevision: outcome.value.revision, currentSettings: outcome.value,
                values: { WORKOS_CLIENT_ID: clientId }, secrets: { WORKOS_API_KEY: { replace: apiKey } },
            })).resolves.toMatchObject({ kind: 'failed', failure: { code: 'workos_platform_unavailable' } });
        }
        expect(harness.requestsFor('/v1/home/settings/set')).toHaveLength(0);
        expect(harness.requestsFor(HOME_BROKER_ENTRIES_PATH_V1)).toHaveLength(2);
    } finally {
        installed.mockRestore();
        config.mockRestore();
        browserStorage.restore();
        Object.defineProperty(Platform, 'OS', { configurable: true, value: previousPlatform });
    }
});

it.each([['plain', 'default'], ['e2ee', 'default'], ['e2ee', 'ask']] as const)(
    'submits Home and Team provider form presses and offers Team Start (%s custodian, %s App policy)', async (mode, policy) => {
    const { Platform } = await import('react-native');
    const { createAccountTokenForTests } = await import('@/dev/testkit/fixtures/accountToken');
    const { createAccountEncryptionCurrentnessFixtureForCredentials } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
    const { installLocalStorageMock } = await import('@/auth/storage/tokenStorage.web.testHelpers');
    const appConfig = await import('@/sync/runtime/appConfig');
    const { encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
    const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const { deriveAccountMlDsa65PublicKey } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
    const { BrokerJobV1Schema, SignedBrokerEntryV1Schema, computeBrokerEntryDigestV1, verifyBrokerOwnerSignatureV1 } = await import('@happier-dev/protocol/broker/brokerJobV1');
    const { BrokerPermissionEnrollmentV1Schema, createBrokerPermissionSigningInputV1 } =
        await import('@happier-dev/protocol/broker/brokerPermissionV1');
    const { prepareComputeProviderConnect, prepareComputeProviderReplace } = await import('./homeComputeBroker');
    const { connectHomeComputeProvider, replaceHomeComputeProviderKey } = await import('./homeComputeOperations');
    const { connectTeamComputeProvider, replaceTeamComputeProviderKey } = await import('../teams/teamComputeOperations');
    const { HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1, HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1 } =
        await import('@happier-dev/protocol/home/governance');
    const { TEAM_COMPUTE_ACTION_IDS_V1 } = await import('@happier-dev/protocol/teams/actionIdsV1');
    const { BrokerHomeComputeSaveV1Schema, BrokerHomeComputeTermsV1Schema } = await import('@happier-dev/protocol/machines/managed/homeComputeV1');
    const { z } = await import('zod/mini');
    const previousPlatform = Platform.OS;
    const browserStorage = installLocalStorageMock();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    const homeId = 'srv_team-compute-consent';
    const accountId = 'account-admin';
    const teamId = 'team-1';
    const serverUrl = 'https://team-compute-consent.test';
    const brokerId = 'team-compute-broker';
    const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(59));
    const config = vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ happierCloudBrokerPin: {
        v: 1, brokerId, homeId, homeOrigin: serverUrl, callbackUrl: 'https://broker.test/v1/broker/oauth/callback',
        appCallbackUrl: 'https://app.test/oauth/connected-account/callback', proofLifetimeMs: 55_000,
        wrappingKey: { keyId: 'fixture-team-compute-wrapping-key', publicKey: encodeBase64(recipient.publicKey, 'base64url') },
    } });
    try {
        const credentials = mode === 'e2ee' ? {
            token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(new Uint8Array(32).fill(39), 'base64url'),
        } : undefined;
        const serverId = await harness.addHome({ name: 'Team Compute Home', serverUrl, accountId, credentials,
            currentAccount: true, accountEncryptionMode: mode, serverIdentityId: homeId, teamsEnabled: true });
        if (credentials) harness.answer(serverId, '/v1/account/encryption/currentness', {
            body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
        });
        const scope = { serverId, accountId };
        const recipients = await Promise.all(['plain', 'e2ee'].map(async (memberMode, index) => ({
            accountId: `account-${memberMode}`,
            signingPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(new Uint8Array(32).fill(index + 11)), 'base64url'),
        })));
        const preparePath = '/v1/teams/compute/providers/start-permissions/prepare';
        const provider = { pluginId: 'happier.machine.boat', localId: 'boat' };
        const choice = { name: 'Boat', provider, service: { pluginId: 'happier.machine.boat', localId: 'boat-account' } };
        const read = { revision: 1, brokerRequired: true as const, isDeploymentLocked: false, providers: [], choices: [choice],
            memberLimit: { revision: 1, standardHoursPerMemberPerMonth: null } };
        harness.answer(serverId, `POST ${preparePath}`, { body: { recipients } });
        const prepared = await prepareComputeProviderConnect({ scope, read, teamId }, { provider, key: 'provider-key-in-form' });
        expect(prepared).not.toHaveProperty('kind');
        if (!('brokerJob' in prepared)) throw new Error('Expected the App to prepare the Team provider');
        const job = BrokerJobV1Schema.parse(prepared.brokerJob);
        const { enrollment, teamStartPermissions } = z.object({ enrollment: z.looseObject(SignedBrokerEntryV1Schema.shape),
            teamStartPermissions: z.array(BrokerPermissionEnrollmentV1Schema) }).parse(job.input);
        const entry = enrollment.entry;
        expect(harness.requestsFor(preparePath).map(({ input }) => input)).toEqual([{ teamId, providerId: entry.entryId, ownerSigningPublicKey: entry.ownerSigningPublicKey }]);
        expect(teamStartPermissions).toHaveLength(2);
        for (const [index, grant] of teamStartPermissions.entries()) {
            expect(grant.permission).toMatchObject({ computerStart: true, ownerAccountId: accountId, brokerId, homeId,
                subject: { kind: 'person', teamId, resourceId: entry.entryId, ...recipients[index] },
                entries: [{ entryDigest: computeBrokerEntryDigestV1(entry) }],
            });
            expect(await verifyBrokerOwnerSignatureV1(entry.ownerSigningPublicKey, grant.signature,
                createBrokerPermissionSigningInputV1(grant.permission))).toBe(true);
        }
        expect(JSON.stringify(prepared)).not.toContain('provider-key-in-form');

        if (policy === 'ask') {
            await harness.requireUiApproval(serverId, [HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1, HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1,
                TEAM_COMPUTE_ACTION_IDS_V1.connect, TEAM_COMPUTE_ACTION_IDS_V1.replaceKey]);
        }
        const target = { scope, address: { serverId, teamId } };
        const homePrepared = await prepareComputeProviderConnect({ scope, read }, { provider, key: 'provider-key-in-form' });
        if (!('brokerJob' in homePrepared)) throw new Error('Expected the App to prepare the Home provider');
        for (const [owner, connect] of [['home', homePrepared], ['teams', prepared]] as const) {
            const team = owner === 'teams';
            const ownerFields = team ? { teamId } : {};
            const connectPath = `/v1/${owner}/compute/providers/connect`;
            const replacePath = `/v1/${owner}/compute/providers/key/replace`;
            const { enrollment: saved } = BrokerHomeComputeSaveV1Schema.parse(connect.brokerJob.input);
            const { provider: entry } = BrokerHomeComputeTermsV1Schema.parse(saved.entry.settings.rental);
            const row = { name: choice.name, service: choice.service, entry, hasKey: true, running: 0, stopped: 0, standardHoursThisMonth: 0 };
            const stored = { ...row, entry: { ...entry, broker: { signedEntry: { entry: saved.entry, signature: saved.signature },
                entryDigest: computeBrokerEntryDigestV1(saved.entry) } } };
            const { memberLimit, brokerRequired, ...compute } = read;
            const connected = { ...compute, revision: 2, providers: [stored] };
            const direct = { ...compute, revision: 2, providers: [row] };
            const brokerRead = { ...connected, brokerRequired };
            const replace = await prepareComputeProviderReplace({ scope, read: brokerRead, ...ownerFields },
                { providerId: entry.id, key: 'replacement-key-in-form' });
            if (!('brokerJob' in replace)) throw new Error(`Expected the App to prepare the ${owner} replacement`);

            const answerFields = team ? { memberLimit } : { access: { who: 'everyone' }, plansDecide: false };
            harness.answer(serverId, connectPath, { body: { ...brokerRead, ...answerFields } });
            harness.answer(serverId, replacePath, { body: { ...brokerRead, ...answerFields, revision: 3 } });
            const connectedWithBroker = await (team ? connectTeamComputeProvider(target, connect) : connectHomeComputeProvider({ scope, ...connect }));
            const replacedWithBroker = await (team ? replaceTeamComputeProviderKey(target, replace) : replaceHomeComputeProviderKey({ scope, ...replace }));
            expect.soft(connectedWithBroker.kind, `${owner} Broker Connect${connectedWithBroker.kind === 'failed' ? `: ${connectedWithBroker.failure.code}` : ''}`).toBe('succeeded');
            if (connectedWithBroker.kind === 'succeeded') expect.soft(connectedWithBroker.value.revision).toBe(2);
            expect.soft(replacedWithBroker.kind, `${owner} Broker Replace${replacedWithBroker.kind === 'failed' ? `: ${replacedWithBroker.failure.code}` : ''}`).toBe('succeeded');
            if (replacedWithBroker.kind === 'succeeded') expect.soft(replacedWithBroker.value.revision).toBe(3);
            const connectRequests = harness.requestsFor(connectPath);
            const replaceRequests = harness.requestsFor(replacePath);
            expect.soft(connectRequests, `${owner} Broker Connect HTTP requests`).toHaveLength(1);
            expect.soft(replaceRequests, `${owner} Broker Replace HTTP requests`).toHaveLength(1);
            if (connectRequests[0]) expect.soft(connectRequests[0].input).toEqual({ ...connect, ...ownerFields });
            if (replaceRequests[0]) expect.soft(replaceRequests[0].input).toEqual({ ...replace, ...ownerFields });

            harness.answer(serverId, connectPath, { body: { ...direct, ...answerFields } });
            harness.answer(serverId, replacePath, { body: { ...direct, ...answerFields, revision: 3 } });
            const directConnect = await prepareComputeProviderConnect({ scope, read: compute, ...ownerFields }, { provider, key: 'direct-connect' });
            const directReplace = await prepareComputeProviderReplace({ scope, read: direct, ...ownerFields }, { providerId: entry.id, key: 'direct-replace' });
            if ('kind' in directConnect || 'kind' in directReplace) throw new Error(`Expected direct ${owner} inputs`);
            const connectedDirect = await (team ? connectTeamComputeProvider(target, directConnect) : connectHomeComputeProvider({ scope, ...directConnect }));
            const replacedDirect = await (team ? replaceTeamComputeProviderKey(target, directReplace) : replaceHomeComputeProviderKey({ scope, ...directReplace }));
            expect.soft(connectedDirect.kind, `${owner} direct Connect${connectedDirect.kind === 'failed' ? `: ${connectedDirect.failure.code}` : ''}`).toBe('succeeded');
            if (connectedDirect.kind === 'succeeded') expect.soft(connectedDirect.value.revision).toBe(2);
            expect.soft(replacedDirect.kind, `${owner} direct Replace${replacedDirect.kind === 'failed' ? `: ${replacedDirect.failure.code}` : ''}`).toBe('succeeded');
            if (replacedDirect.kind === 'succeeded') expect.soft(replacedDirect.value.revision).toBe(3);
            expect.soft(harness.requestsFor(connectPath).at(-1)?.input).toEqual({ ...directConnect, ...ownerFields });
            expect.soft(harness.requestsFor(replacePath).at(-1)?.input).toEqual({ ...directReplace, ...ownerFields });
        }
        expect.soft(harness.artifacts(serverId).list()).toHaveLength(0);

        harness.answer(serverId, `POST ${preparePath}`, { status: 403, body: { error: 'team_forbidden' } });
        const refused = await prepareComputeProviderConnect({ scope, read, teamId }, { provider, key: 'provider-key-in-form' });
        expect(refused).toMatchObject({ kind: 'failed', failure: { code: 'team_forbidden' } });
    } finally {
        config.mockRestore();
        Object.defineProperty(Platform, 'OS', { configurable: true, value: previousPlatform });
        browserStorage.restore();
        recipient.secretKey.fill(0);
    }
});
