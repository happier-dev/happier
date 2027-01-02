import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { teamPolicyFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { getTeamSnapshot, resetTeamsSnapshotsForTests } from '@/sync/store/teams/teamsSnapshots';
import { createServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

const confirmNative = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { confirm: confirmNative } }).module;
});
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
// Resolve the lazy Action graph during collection, outside interaction deadlines.
await import('@/sync/ops/actions/defaultActionExecutor');
const { archiveTeam, editTeamWorkSetting, removeTeamLogo, restoreTeam, setTeamLogo, setTeamPolicy } = await import('./teamOperations');

beforeEach(async () => {
    await harness.reset();
    resetTeamsSnapshotsForTests();
    confirmNative.mockClear();
});
afterEach(() => {
    resetTeamsSnapshotsForTests();
    standardCleanup();
});

async function target() {
    const serverId = await harness.addHome({ name: 'Home', serverUrl: 'https://home.example', accountId: 'account' });
    return { scope: createServerAccountScope(serverId, 'account')!, address: { serverId, teamId: 'team-1' } };
}

type Confirmation = Parameters<typeof archiveTeam>[0];

describe('Team lifecycle and logo mutations', () => {
    it.each([
        ['archive', '/v1/teams/archive', async (confirmation: Confirmation) => archiveTeam(confirmation)],
        ['restore', '/v1/teams/restore', async (confirmation: Confirmation) => restoreTeam(confirmation)],
        ['set logo', '/v1/teams/logo/set', async (confirmation: Confirmation) =>
            setTeamLogo({ ...confirmation, image: { mimeType: 'image/png', dataBase64: 'aGVsbG8=' } })],
        ['remove logo', '/v1/teams/logo/remove', async (confirmation: Confirmation) => removeTeamLogo(confirmation)],
    ] as const)('publishes the %s result through the shared Action front door', async (_name, path, invoke) => {
        const confirmation = await target();
        const team = teamSummaryFixture({ name: 'Updated Team' });
        harness.answer(confirmation.scope.serverId, path, { body: team });

        await expect(invoke(confirmation)).resolves.toEqual({ kind: 'succeeded', team });

        expect(harness.requestsFor(path)).toHaveLength(1);
        expect(getTeamSnapshot(confirmation.scope, confirmation.address)?.data).toEqual(team);
    });
});

describe('setTeamPolicy', () => {
    it('changes the audience for new Team Reviews independently of Session defaults', async () => {
        const targetTeam = await target();
        const team = teamSummaryFixture({ policy: teamPolicyFixture({
            sessionCreationPolicy: 'team_default', reviewCreationPolicy: 'team_required',
        }) });
        const path = '/v1/teams/policy/set';
        harness.answer(targetTeam.scope.serverId, path, { body: team });

        await expect(setTeamPolicy({ ...targetTeam, reviewCreationPolicy: 'team_required' }))
            .resolves.toEqual({ kind: 'succeeded', team });

        expect(harness.requestsFor(path).map(request => request.input)).toEqual([
            { v: 1, teamId: 'team-1', reviewCreationPolicy: 'team_required' },
        ]);
        expect(getTeamSnapshot(targetTeam.scope, targetTeam.address)?.data?.policy).toMatchObject({
            sessionCreationPolicy: 'team_default', reviewCreationPolicy: 'team_required',
        });
    });

    it('publishes the Browser policy from the existing Team policy Action', async () => {
        const targetTeam = await target();
        const team = teamSummaryFixture({ policy: teamPolicyFixture({ userBrowserExtension: 'capture_only' }) });
        const path = '/v1/teams/policy/set';
        harness.answer(targetTeam.scope.serverId, path, { body: team });

        await expect(setTeamPolicy({ ...targetTeam, userBrowserExtension: 'capture_only' }))
            .resolves.toEqual({ kind: 'succeeded', team });
        expect(harness.requestsFor(path).map(request => request.input)).toEqual([
            { v: 1, teamId: 'team-1', userBrowserExtension: 'capture_only' },
        ]);
        expect(getTeamSnapshot(targetTeam.scope, targetTeam.address)?.data?.policy.userBrowserExtension).toBe('capture_only');
    });

    it('submits the prior authentication value and replacement as one policy patch', async () => {
        const confirmation = await target();
        const authenticationPolicy = {
            v: 1 as const,
            mode: 'restricted' as const,
            accepted: [{ kind: 'home_method' as const, methodId: 'email_password' }],
        };
        const team = teamSummaryFixture({ policy: teamPolicyFixture({ authenticationPolicy }) });
        const path = '/v1/teams/policy/set';
        harness.answer(confirmation.scope.serverId, path, { body: team });

        await expect(setTeamPolicy({ ...confirmation, previousAuthenticationPolicy: null, authenticationPolicy }))
            .resolves.toEqual({ kind: 'succeeded', team });

        expect(harness.requestsFor(path)[0]?.input).toEqual({
            v: 1, teamId: 'team-1', previousAuthenticationPolicy: null, authenticationPolicy,
        });
        expect(getTeamSnapshot(confirmation.scope, confirmation.address)?.data?.policy.authenticationPolicy).toEqual(authenticationPolicy);
    });

    it('replaces a malformed stored authentication policy using its repair basis', async () => {
        const confirmation = await target();
        const team = teamSummaryFixture({ policy: teamPolicyFixture({ authenticationPolicy: null }) });
        const path = '/v1/teams/policy/set';
        harness.answer(confirmation.scope.serverId, path, { body: team });

        await expect(setTeamPolicy({
            ...confirmation,
            previousAuthenticationPolicy: { v: 1, status: 'repair_required' },
            authenticationPolicy: null,
        })).resolves.toEqual({ kind: 'succeeded', team });

        expect(harness.requestsFor(path)[0]?.input).toEqual({
            v: 1, teamId: 'team-1', previousAuthenticationPolicy: { v: 1, status: 'repair_required' },
            authenticationPolicy: null,
        });
    });
});

describe('editTeamWorkSetting', () => {
    const settingId = 'coordinationHelperQuietReport';
    const others = { settingFromANewerRelease: { on: true } };
    const value = { afterMinutes: 20 };
    const policyPath = '/v1/teams/policy/set';

    it.each([
        ['chooses a value', { kind: 'choose', value }, { managedSettings: { target: { kind: 'team' }, settingId, expectedRevision: 7, settings: { [settingId]: value } } }],
        ['takes a value out', { kind: 'take_out' }, { managedSettings: { target: { kind: 'team' }, settingId, expectedRevision: 7, settings: {} } }],
        ['fixes a value', { kind: 'fix', value }, { managedFixedSetting: { settingId, mode: 'fixed', value, expectedRevision: 7 } }],
        ['frees a value', { kind: 'free' }, { managedFixedSetting: { settingId, mode: 'member_choice', expectedRevision: 7 } }],
    ] as const)('%s against the revision it read and keeps every other setting', async (_name, edit, sent) => {
        const targetTeam = await target();
        const team = teamSummaryFixture({ policy: teamPolicyFixture({ managedDefaultsRevision: 7,
            managedDefaults: { team: { settings: { ...others, [settingId]: edit.kind === 'fix' ? value : { afterMinutes: 5 } } }, groups: {} } }) });
        harness.answer(targetTeam.scope.serverId, '/v1/teams/get', { body: team });
        harness.answer(targetTeam.scope.serverId, policyPath, { body: team });

        await expect(editTeamWorkSetting({ ...targetTeam, settingId, edit })).resolves.toMatchObject({ kind: 'succeeded' });

        expect(harness.requestsFor(policyPath).map(request => request.input)).toEqual([{ v: 1, teamId: 'team-1', ...sent }]);
    });

    it('refuses to fix the first admin’s displayed value after another admin changes it', async () => {
        const targetTeam = await target();
        const firstAdminDisplayedValue = { afterMinutes: 5 };
        const secondAdminSaved = teamSummaryFixture({ policy: teamPolicyFixture({
            managedDefaultsRevision: 8,
            managedDefaults: { team: { settings: { [settingId]: { afterMinutes: null } } }, groups: {} },
        }) });
        harness.answer(targetTeam.scope.serverId, '/v1/teams/get', { body: secondAdminSaved });
        harness.answer(targetTeam.scope.serverId, policyPath, { body: secondAdminSaved });

        await expect(editTeamWorkSetting({ ...targetTeam, settingId, edit: { kind: 'fix', value: firstAdminDisplayedValue } }))
            .resolves.toMatchObject({ kind: 'failed', failure: { kind: 'conflict', code: 'team_conflict' } });
        expect(harness.requestsFor(policyPath)).toEqual([]);
    });

    it('returns the conflict when somebody changed the Team in between', async () => {
        const targetTeam = await target();
        harness.answer(targetTeam.scope.serverId, '/v1/teams/get',
            { body: teamSummaryFixture({ policy: teamPolicyFixture({ managedDefaultsRevision: 7 }) }) });
        harness.answer(targetTeam.scope.serverId, policyPath, { status: 409, body: { error: 'team_conflict' } });

        await expect(editTeamWorkSetting({ ...targetTeam, settingId, edit: { kind: 'free' } }))
            .resolves.toMatchObject({ kind: 'failed', failure: { code: 'team_conflict' } });
    });

    it('refuses the edit without retrying when Home does not return a Settings revision', async () => {
        const targetTeam = await target();
        harness.answer(targetTeam.scope.serverId, '/v1/teams/get', { body: teamSummaryFixture() });

        await expect(editTeamWorkSetting({ ...targetTeam, settingId, edit: { kind: 'free' } }))
            .resolves.toMatchObject({ kind: 'failed', failure: { code: 'setting_value_unavailable', retryable: false } });
        expect(harness.requestsFor(policyPath)).toEqual([]);
    });
});
