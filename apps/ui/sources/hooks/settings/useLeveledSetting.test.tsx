import { afterEach, expect, it } from 'vitest';
import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowMutationRequestV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import type { LeveledSettingDescriptorV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { act, renderHook, standardCleanup, teamGroupFixture, teamPolicyFixture, teamSummaryFixture } from '@/dev/testkit';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { useLeveledSetting } = await import('./useLeveledSetting');
const { retainAccountSettingsRawSnapshot } = await import('@/sync/engine/settings/accountSettingsRawSnapshot');
const id = 'coordinationHelperQuietReport';

afterEach(async () => {
    standardCleanup();
    await homes.reset();
});

it('keeps Me and the Project distinct and preserves the choice when a reset is refused', async () => {
    const accountId = 'account-settings';
    const serverUrl = 'https://leveled-settings.test';
    const serverId = await homes.addHome({ name: 'Work Home', serverUrl, accountId,
        currentAccount: true, accountEncryptionMode: 'plain' });
    const projectRef = { serverId, projectKey: 'project-app' };
    const key = { kind: 'project-session-defaults', ...projectRef };
    const defaults = { settings: { [id]: { afterMinutes: 9 } }, preferredLocalCheckout: 'own_worktree' };
    const readPath = `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`;
    const mutatePath = `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`;
    homes.answer(serverId, `POST ${readPath}`, {
        body: { status: 'present', row: { key, revision: 24, content: { t: 'plain', v: { key, value: defaults } } } },
    });
    homes.answer(serverId, 'GET /v2/account/settings', {
        body: { version: 1, content: { t: 'plain', v: { [id]: { afterMinutes: 4 } } } },
    });
    homes.answer(serverId, 'POST /v1/home/governance/get', { body: { homeDefaults: null } });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request: homes.request });
    try {
        retainAccountSettingsRawSnapshot({ serverId, accountId }, 1, { [id]: { afterMinutes: 4 } });
        const place = { kind: 'project', scope: 'personal', projectRef, serverId } as const;
        const hook = await renderHook(() => ({
            me: useLeveledSetting(id, { kind: 'me' }),
            project: useLeveledSetting(id, place),
            anotherProjectRow: useLeveledSetting(id, place),
        }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().me.status).toBe('ready'));
        await waitForHomeGovernance(() => expect(hook.getCurrent().project.status).toBe('ready'));
        expect(hook.getCurrent().me.counts).toMatchObject({ source: 'member', value: { afterMinutes: 4 } });
        expect(hook.getCurrent().project.own).toEqual({ state: 'chosen', value: { afterMinutes: 9 } });
        expect(hook.getCurrent().project.counts).toMatchObject({ source: 'personal-project', value: { afterMinutes: 9 } });
        expect(hook.getCurrent().project.candidates.map(candidate => candidate.source)).toEqual(['personal-project', 'member', 'default']);
        expect(hook.getCurrent().project.next).toMatchObject({ source: 'member', value: { afterMinutes: 4 } });
        expect(hook.getCurrent().anotherProjectRow.own).toEqual(hook.getCurrent().project.own);
        expect(homes.requestsFor(readPath)).toHaveLength(1);
        homes.answer(serverId, `POST ${mutatePath}`, { body: { status: 'conflict', key, revision: 25 } });
        await act(async () => { await hook.getCurrent().project.reset(); });
        expect(hook.getCurrent().project.failure).toMatchObject({ errorCode: 'project_organization_conflict' });
        expect(hook.getCurrent().project.own).toEqual({ state: 'chosen', value: { afterMinutes: 9 } });
        let retriedMutation: unknown;
        homes.answer(serverId, `POST ${mutatePath}`, { select: input => {
            const [mutation] = ProjectAccountRowMutationRequestV1Schema.parse(input).mutations;
            retriedMutation = mutation;
            return { body: { status: 'updated', rows: [{ key, revision: 25, content: mutation?.content }], cursor: 25 } };
        } });
        await act(async () => { await hook.getCurrent().project.retry(); });
        expect(retriedMutation).toMatchObject({ key, expectedRevision: 24,
            content: { t: 'plain', v: { value: { preferredLocalCheckout: 'own_worktree', settings: {} } } } });
        expect(hook.getCurrent().project.failure).toBeNull();
        expect(hook.getCurrent().project.own).toEqual({ state: 'unset' });
        expect(hook.getCurrent().anotherProjectRow.own).toEqual({ state: 'unset' });
        expect(hook.getCurrent().project.counts).toMatchObject({ source: 'member', value: { afterMinutes: 4 } });
        const writes = homes.requestsFor(mutatePath).length;
        await act(async () => { await hook.getCurrent().project.reset(); });
        expect(homes.requestsFor(mutatePath)).toHaveLength(writes);

        await act(async () => {
            retainAccountSettingsRawSnapshot({ serverId, accountId }, 2, {});
        });
        expect(hook.getCurrent().project.counts).toMatchObject({ source: 'default' });

        await act(async () => {
            retainAccountSettingsRawSnapshot({ serverId, accountId }, 3, { [id]: { afterMinutes: 'unknown' } });
        });
        expect(hook.getCurrent().me.own).toEqual({ state: 'unreadable' });
        const candidate = hook.getCurrent().project.candidates.find(entry => entry.source === 'member');
        expect(candidate).toMatchObject({ unreadable: true });
        expect(candidate).not.toHaveProperty('value');
        await hook.unmount();
    } finally {
        await connection.dispose();
    }
});
it('names only the effective Groups of the selected Team using the existing Group read', async () => {
    const accountId = 'account-settings';
    const serverId = await homes.addHome({ name: 'Work Home', serverUrl: 'https://leveled-group-settings.test',
        accountId, currentAccount: true, accountEncryptionMode: 'plain', teamsEnabled: true });
    const teamId = 'team-1';
    const scope = { serverId, accountId };
    const address = { serverId, teamId };
    const path = '/v1/teams/groups/list';
    homes.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture({
        id: teamId, managedDefaultsGroupIds: ['shop', 'dispatch'],
        policy: teamPolicyFixture({ managedDefaults: { team: {}, groups: {
            shop: { settings: { [id]: { afterMinutes: 5 } } },
            dispatch: { settings: { [id]: { afterMinutes: 8 } } },
            other: { settings: { [id]: { afterMinutes: 13 } } },
        } } }),
    }) });
    homes.answer(serverId, path, { body: { items: [
        teamGroupFixture({ id: 'shop', teamId, name: 'Online shop' }),
        teamGroupFixture({ id: 'dispatch', teamId, name: 'Dispatch' }),
        teamGroupFixture({ id: 'other', teamId, name: 'Other Group' }),
    ], nextCursor: null } });
    const { useTeamGroups } = await import('@/hooks/teams/useTeamGroups');
    const setting = await renderHook(() => useLeveledSetting(id, { kind: 'team', ...address }));
    const groupCandidates = () => setting.getCurrent().candidates.filter(candidate => candidate.source === 'group');
    try {
        await waitForHomeGovernance(() => expect(setting.getCurrent().status).toBe('ready'));
        expect(groupCandidates()).toHaveLength(2);
        expect(groupCandidates().map(candidate => candidate.names)).toEqual([
            expect.not.objectContaining({ groupName: expect.anything() }),
            expect.not.objectContaining({ groupName: expect.anything() }),
        ]);
        expect(homes.requestsFor(path)).toHaveLength(0);

        const roster = await renderHook(() => useTeamGroups({ scope, address, archived: 'active', enabled: true }));
        try {
            await waitForHomeGovernance(() => expect(roster.getCurrent().rows).toHaveLength(3));
            await waitForHomeGovernance(() => expect(groupCandidates()).toMatchObject([
                { value: { afterMinutes: 5 }, names: { groupName: 'Online shop' } },
                { value: { afterMinutes: 8 }, names: { groupName: 'Dispatch' } },
            ]));
            expect(homes.requestsFor(path)).toHaveLength(1);
        } finally { await roster.unmount(); }
    } finally { await setting.unmount(); }
});
it('knows the name of a Group that chose the setting without the Team’s list, and reads no other Group', async () => {
    const accountId = 'account-settings';
    const serverId = await homes.addHome({ name: 'Work Home', serverUrl: 'https://leveled-group-name.test',
        accountId, currentAccount: true, accountEncryptionMode: 'plain', teamsEnabled: true });
    const teamId = 'team-1';
    const path = '/v1/teams/groups/get';
    homes.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture({
        id: teamId, managedDefaultsGroupIds: ['shop', 'dispatch'],
        policy: teamPolicyFixture({ managedDefaults: { team: {}, groups: { shop: { settings: { [id]: { afterMinutes: 5 } } }, dispatch: {} } } }),
    }) });
    homes.answer(serverId, path, { body: teamGroupFixture({ id: 'shop', teamId, name: 'Online shop' }) });
    const setting = await renderHook(() => useLeveledSetting(id, { kind: 'team', serverId, teamId }));
    try {
        await waitForHomeGovernance(() => expect(setting.getCurrent().candidates.find(({ source }) => source === 'group')).toMatchObject({
            value: { afterMinutes: 5 }, names: { groupName: 'Online shop' },
        }));
        expect(homes.requestsFor(path).map(({ input }) => input)).toEqual([expect.objectContaining({ teamId, groupId: 'shop' })]);
        expect(homes.requestsFor('/v1/teams/groups/list')).toHaveLength(0);
    } finally { await setting.unmount(); }
});
it('shows a Group’s own value of a declared setting beside what the Team fixed', async () => {
    const accountId = 'account-settings';
    const serverId = await homes.addHome({ name: 'Work Home', serverUrl: 'https://declared-team-fix.test',
        accountId, currentAccount: true, accountEncryptionMode: 'plain', teamsEnabled: true });
    const teamId = 'team-1';
    const declaredId = 'example.first/settings/account/work/fields/summaries';
    const descriptor: LeveledSettingDescriptorV1<string> = { defaultValue: 'show', scope: 'agent', settingsTargets: ['team', 'group'],
        read: value => value === 'show' || value === 'hide' ? { ok: true, value } : { ok: false } };
    homes.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture({ id: teamId, name: 'Review Team', managedDefaultsGroupIds: ['shop'],
        policy: teamPolicyFixture({ managedDefaults: { team: { fixedSettings: { [declaredId]: 'hide' } }, groups: { shop: { settings: { [declaredId]: 'show' } } } } }),
    }) });
    homes.answer(serverId, '/v1/teams/groups/get', { body: teamGroupFixture({ id: 'shop', teamId, name: 'Online shop' }) });
    const hook = await renderHook(() => ({
        team: useLeveledSetting({ id: declaredId, descriptor }, { kind: 'team', serverId, teamId }),
        group: useLeveledSetting({ id: declaredId, descriptor }, { kind: 'group', serverId, teamId, groupId: 'shop' }),
    }));
    try {
        await waitForHomeGovernance(() => expect(hook.getCurrent()).toMatchObject({ team: { status: 'ready' }, group: { status: 'ready' } }));
        const { team, group } = hook.getCurrent();
        expect(team).toMatchObject({ own: { state: 'chosen', value: 'hide' }, binding: { fixed: true } });
        expect(group).toMatchObject({ own: { state: 'chosen', value: 'show' }, canEdit: false,
            counts: { status: 'available', source: 'team', value: 'hide', lock: { organization: 'Review Team' } } });
    } finally { await hook.unmount(); }
});

it('updates Me when its stored legacy mode changes and resets it with the modern choice', async () => {
    const accountId = 'account-settings';
    const serverUrl = 'https://limit-settings.test';
    const serverId = await homes.addHome({ name: 'Work Home', serverUrl, accountId,
        currentAccount: true, accountEncryptionMode: 'plain' });
    const limit = USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID;
    const prompt = { resumePromptMode: 'custom', customResumePrompt: 'Continue the work' };
    let version = 1;
    let settings: Record<string, unknown> = { usageLimitRecoverySettingsV1: prompt };
    homes.answer(serverId, 'GET /v2/account/settings', { select: () => ({ body: {
        version, content: { t: 'plain', v: settings },
    } }) });
    homes.answer(serverId, 'POST /v2/account/settings', { select: raw => {
        const update = AccountSettingsV2UpdateRequestSchema.parse(raw);
        if (update.content?.t !== 'plain') throw new Error('Expected the Plain Account');
        expect(update.expectedVersion).toBe(version);
        settings = update.content.v;
        return { body: { success: true, version: ++version } };
    } });
    homes.answer(serverId, 'POST /v1/home/governance/get', { body: { homeDefaults: { settings: { [limit]: 'wait' } } } });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request: homes.request });
    try {
        retainAccountSettingsRawSnapshot({ serverId, accountId }, version, settings);
        const hook = await renderHook(() => useLeveledSetting(limit, { kind: 'me' }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('ready'));
        expect(hook.getCurrent().counts).toMatchObject({ source: 'home', value: 'wait' });

        settings = { usageLimitRecoverySettingsV1: { ...prompt, mode: 'auto_wait' } };
        await act(async () => { retainAccountSettingsRawSnapshot({ serverId, accountId }, ++version, settings); });
        expect(hook.getCurrent().own).toEqual({ state: 'chosen', value: 'legacy_auto_wait' });
        expect(hook.getCurrent().counts).toMatchObject({ source: 'member', value: 'legacy_auto_wait' });

        await act(async () => { await hook.getCurrent().choose('ask'); });
        expect(hook.getCurrent().counts).toMatchObject({ source: 'member', value: 'ask' });
        expect(settings).toMatchObject({ [limit]: 'ask', usageLimitRecoverySettingsV1: { ...prompt, mode: 'auto_wait' } });

        await act(async () => { await hook.getCurrent().reset(); });
        expect(hook.getCurrent().own).toEqual({ state: 'unset' });
        expect(hook.getCurrent().counts).toMatchObject({ source: 'home', value: 'wait' });
        expect(settings).toMatchObject({ usageLimitRecoverySettingsV1: prompt });
        expect(settings).not.toHaveProperty(limit);
        expect(settings.usageLimitRecoverySettingsV1).not.toHaveProperty('mode');
        const writes = homes.requestsFor('/v2/account/settings').filter(request => request.method === 'POST').length;
        await act(async () => { await hook.getCurrent().reset(); });
        expect(homes.requestsFor('/v2/account/settings').filter(request => request.method === 'POST')).toHaveLength(writes);
        await hook.unmount();
    } finally {
        await connection.dispose();
    }
});
