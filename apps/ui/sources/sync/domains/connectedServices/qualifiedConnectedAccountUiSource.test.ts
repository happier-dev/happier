import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

const network = { responses: [] as unknown[], requests: [] as Array<{ path: string; method: string; body?: unknown }> };

import { serverFetch } from '@/sync/http/client';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { executeConnectedServiceConfigurationActionV1, type ConnectedServiceConfigurationActionHostV1 } from '@happier-dev/protocol/connect/execute-configuration-action';
import { buildQualifiedConnectedAccountGroupMutationRequestV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountGroupRequestsV4';
import type { ConnectedServiceConfigurationActionIdV1 } from '@happier-dev/protocol/connect/configurationActionsV1';

import {
    createQualifiedConnectedAccountGroupsClient,
    fromQualifiedGroup,
    MEMBER_PRIORITY_STEP,
    nextMemberPriority,
} from './qualifiedConnectedAccountUiSource';

describe('nextMemberPriority', () => {
    it('starts the ladder at one step for the first member', () => {
        expect(nextMemberPriority([])).toBe(MEMBER_PRIORITY_STEP);
    });

    it('appends one full step past the highest existing priority', () => {
        expect(nextMemberPriority([{ priority: 100 }, { priority: 300 }])).toBe(300 + MEMBER_PRIORITY_STEP);
    });
});

const credentials = {
    token: 'token',
    secret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
};
const service = {
    pluginId: 'happier.scm.forge.github',
    localId: 'github-account',
};
const host: ConnectedServiceConfigurationActionHostV1 = {
    assertCurrent() {}, async resolveAgent() { return null; }, async resetQuota() {},
    async mutatePurposeBindings() { throw new Error('unexpected_purpose_write'); },
    async request({ path, method, body }) { return await (await serverFetch(path, { method,
        headers: { Authorization: `Bearer ${credentials.token}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, { includeAuth: false })).json(); },
};
const executor = createActionExecutor(createActionExecutorBoundaryFixture({ connectedServiceAction: ({ actionId, input }) =>
    executeConnectedServiceConfigurationActionV1(host, actionId, input) }));
const executedActions: ConnectedServiceConfigurationActionIdV1[] = [];
const mutation = {
    async execute(actionId: ConnectedServiceConfigurationActionIdV1, input: unknown) {
        executedActions.push(actionId);
        const result = await executor.execute(actionId, input, { surface: 'ui', authority: 'present_user', serverId: 'home', runtimeAccountId: 'account' });
        if (!result.ok) throw Object.assign(new Error(result.error), { code: result.errorCode });
        return result.result;
    },
};
const policy = {
    v: 2 as const,
    strategy: 'least_limited' as const,
    autoSwitch: false,
    switchOn: {
        usageLimit: true,
        authExpired: true,
        accountChanged: true,
        refreshFailure: false,
    },
    cooldownMs: 30_000,
    honorProviderResetsAt: true,
    autoRestorePrimaryWhenReset: false,
    softSwitchRemainingPercent: 15,
    probeIfSnapshotOlderThanMs: 300_000,
    preTurnProbeMode: 'when_stale' as const,
    preTurnProbeOrder: 'current_first_then_candidates' as const,
    recoveryMode: 'switch_or_wait' as const,
    resumePromptMode: 'standard' as const,
};
const qualifiedGroup = {
    v: 1 as const,
    ref: { service, groupId: 'team' },
    displayName: 'Team',
    policy,
    activeConnectedAccountId: 'account-a',
    incarnation: 'qualified-group-row-team',
    generation: 4,
    runtimeStateRevision: 7,
    state: {},
    createdAt: 1,
    updatedAt: 1,
    members: [{
        v: 1 as const,
        connectedAccountId: 'account-a',
        priority: 100,
        enabled: true,
        state: {},
        createdAt: 1,
        updatedAt: 1,
    }],
};
describe('createQualifiedConnectedAccountGroupsClient', () => {
    beforeEach(async () => {
        network.responses.length = 0;
        network.requests.length = 0;
        // HTTP is the genuine boundary; request authority, parsing and pool ownership stay real.
        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/health' || url.pathname === '/v1/auth/ping') return Response.json({ ok: true });
            network.requests.push({ path: `${url.pathname}${url.search}`, method: init?.method ?? 'GET',
                ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) } : {}) });
            if (!network.responses.length) throw new Error('unexpected_http');
            return Response.json(network.responses.shift());
        });
        await upsertAndActivateServer({ serverUrl: 'https://qualified-accounts.test', scope: 'device' });
    });
    afterEach(resetRuntimeFetch);

    it('exposes active-since only when it belongs to the projected active account', () => {
        const matching = fromQualifiedGroup({ ...qualifiedGroup,
            state: { activeSince: { accountId: 'account-a', atMs: 123 } } }, service);
        expect(matching?.activeSince).toEqual({ accountId: 'account-a', atMs: 123 });
        const stale = fromQualifiedGroup({ ...qualifiedGroup,
            state: { activeSince: { accountId: 'old-account', atMs: 12 } } }, service);
        expect(stale?.activeSince).toBeNull();
        expect(stale?.state.activeSince).toBeNull();
        expect(fromQualifiedGroup(qualifiedGroup, service).activeSince).toBeNull();
    });

    it('carries shared member identity, active time and mutation targets without a personal account ref', async () => {
        const teamCredential = { teamId: 'team-one', resourceId: 'shared-one' };
        const memberKey = 'account-a';
        const borrowed = { v: 1 as const, priority: 200, enabled: true, state: {}, createdAt: 1, updatedAt: 1, teamCredential, memberKey };
        const sharedGroup = { ...qualifiedGroup, activeConnectedAccountId: null,
            activeTeamCredentialMemberKey: memberKey,
            state: { activeSince: { memberKey, atMs: 456 } },
            members: [qualifiedGroup.members[0], borrowed] };
        const projected = fromQualifiedGroup(sharedGroup, service);
        expect(projected.members[1]).toMatchObject({ teamCredential, memberKey });
        expect(projected.members[1]).not.toHaveProperty('ref');
        expect(projected.activeSince).toEqual({ memberKey, atMs: 456 });
        const client = createQualifiedConnectedAccountGroupsClient({ service, mutation });
        network.responses.push({ group: sharedGroup }, { group: sharedGroup });
        await client.addMember({ group: fromQualifiedGroup(qualifiedGroup, service), teamCredential });
        await client.patchMember({ group: projected, memberKey, enabled: false });
        expect(network.requests[0]?.body).toMatchObject({ teamCredential, expectedGeneration: 4 });
        expect(network.requests[1]?.body).toMatchObject({ memberKey, enabled: false, expectedGeneration: 4 });
        expect(network.requests[0]?.body).not.toHaveProperty('connectedAccountId');
        expect(network.requests[1]?.body).not.toHaveProperty('connectedAccountId');
    });

    it('refuses edits without Action custody', async () => {
        const client = createQualifiedConnectedAccountGroupsClient({ service });
        await expect(client.create({ groupId: 'new', displayName: 'New' })).rejects.toMatchObject({ code: 'action_authorization_unavailable' });
        expect(network.requests.every(request => request.method === 'GET')).toBe(true);
    });

    it('retains exact qualified refs and threads only V4 revision semantics', async () => {
        executedActions.length = 0;
        network.responses.push({
            group: {
                ...qualifiedGroup,
                policy: { ...policy, autoSwitch: true },
                runtimeStateRevision: 8,
            },
        });
        const switched = {
            group: {
                ...qualifiedGroup,
                activeConnectedAccountId: 'account-a',
                generation: 5,
                runtimeStateRevision: 9,
            },
        };
        network.responses.push(switched, switched);
        const client = createQualifiedConnectedAccountGroupsClient({
            service,
            mutation,
        });

        const group = fromQualifiedGroup(qualifiedGroup, service);
        expect(group).toEqual(expect.objectContaining({
            ref: { service, groupId: 'team' },
            revision: {
                protocol: 'v4',
                incarnation: 'qualified-group-row-team',
                generation: 4,
                runtimeStateRevision: 7,
            },
            members: [expect.objectContaining({
                ref: { service, accountId: 'account-a' },
            })],
        }));
        await client.patch({
            group: group!,
            policy: { autoSwitch: true },
        });
        await client.setActiveAccount({
            group: group!,
            account: { service, accountId: 'account-a' },
            overrideRuntimeCooldown: true,
        });
        expect(executedActions).toEqual(['connectedServices.pools.patch', 'connectedServices.pools.switchNow', 'connectedServices.pools.get']);

        expect(network.requests[0]).toEqual(buildQualifiedConnectedAccountGroupMutationRequestV4('patch', {
            service,
            groupId: 'team',
            policy: { ...policy, autoSwitch: true },
            expectedGeneration: 4,
            expectedIncarnation: 'qualified-group-row-team',
            expectedRuntimeStateRevision: 7,
        }));
        expect(network.requests[1]).toEqual({ method: 'POST', path: '/v4/connect/qualified/group/active-account', body: {
            group: { service, groupId: 'team' },
            connectedAccountId: 'account-a',
            expectedGeneration: 4,
            expectedIncarnation: 'qualified-group-row-team',
            expectedRuntimeStateRevision: 7,
            overrideRuntimeCooldown: true,
        } });
    });

    it('keeps admitted V4 create/member CRUD on exact qualified refs and runtime revisions', async () => {
        network.responses.push(...Array.from({ length: 4 }, () => ({ group: qualifiedGroup })));
        const client = createQualifiedConnectedAccountGroupsClient({
            service,
            mutation,
        });
        const group = {
            ref: qualifiedGroup.ref,
            displayName: qualifiedGroup.displayName,
            policy: qualifiedGroup.policy,
            activeAccountId: qualifiedGroup.activeConnectedAccountId,
            revision: {
                protocol: 'v4' as const,
                incarnation: qualifiedGroup.incarnation,
                generation: qualifiedGroup.generation,
                runtimeStateRevision:
                    qualifiedGroup.runtimeStateRevision,
            },
            state: qualifiedGroup.state,
            members: qualifiedGroup.members.map((member) => ({
                ref: {
                    service,
                    accountId: member.connectedAccountId,
                },
                priority: member.priority,
                enabled: member.enabled,
                state: member.state,
            })),
        };
        const account = { service, accountId: 'account-b' };

        await client.create({ groupId: 'team', displayName: 'Team' });
        await client.addMember({ group, account });
        await client.patchMember({
            group,
            account,
            enabled: false,
            priority: 200,
        });
        await client.removeMember({ group, account });
        expect(network.requests[0]).toEqual(buildQualifiedConnectedAccountGroupMutationRequestV4('create', {
            service,
            group: { groupId: 'team', displayName: 'Team' },
        }));
        expect(network.requests[1]).toEqual(buildQualifiedConnectedAccountGroupMutationRequestV4('addMember', {
            group: { service, groupId: 'team' },
            connectedAccountId: 'account-b',
            priority: 200,
            enabled: true,
            expectedGeneration: 4,
            expectedIncarnation: qualifiedGroup.incarnation,
            expectedRuntimeStateRevision: 7,
        }));
        expect(network.requests[2]).toEqual(buildQualifiedConnectedAccountGroupMutationRequestV4('patchMember', {
            group: { service, groupId: 'team' },
            connectedAccountId: 'account-b',
            enabled: false,
            priority: 200,
            expectedGeneration: 4,
            expectedIncarnation: qualifiedGroup.incarnation,
            expectedRuntimeStateRevision: 7,
        }));
        expect(network.requests[3]).toEqual(buildQualifiedConnectedAccountGroupMutationRequestV4('removeMember', {
            group: { service, groupId: 'team' },
            connectedAccountId: 'account-b',
            expectedGeneration: 4,
            expectedIncarnation: qualifiedGroup.incarnation,
            expectedRuntimeStateRevision: 7,
        }));
    });

    it('rejects a mutation response bound to another group id', async () => {
        network.responses.push({
            group: {
                ...qualifiedGroup,
                ref: { service, groupId: 'other-team' },
            },
        });
        const client = createQualifiedConnectedAccountGroupsClient({
            service,
            mutation,
        });
        const group = {
            ref: qualifiedGroup.ref,
            displayName: qualifiedGroup.displayName,
            policy: qualifiedGroup.policy,
            activeAccountId: qualifiedGroup.activeConnectedAccountId,
            revision: {
                protocol: 'v4' as const,
                incarnation: qualifiedGroup.incarnation,
                generation: qualifiedGroup.generation,
                runtimeStateRevision: qualifiedGroup.runtimeStateRevision,
            },
            state: qualifiedGroup.state,
            members: [],
        };

        await expect(client.patch({ group, displayName: 'Renamed' }))
            .rejects.toMatchObject({
                code: 'qualified_connected_accounts_inconsistent_peer',
            });
    });

    it('rejects a create response bound to another group id', async () => {
        network.responses.push({
            group: {
                ...qualifiedGroup,
                ref: { service, groupId: 'other-team' },
            },
        });
        const client = createQualifiedConnectedAccountGroupsClient({
            service,
            mutation,
        });

        await expect(client.create({ groupId: 'team', displayName: 'Team' }))
            .rejects.toMatchObject({
                code: 'qualified_connected_accounts_inconsistent_peer',
            });
    });

});
