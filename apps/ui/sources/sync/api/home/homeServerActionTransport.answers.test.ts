import { beforeAll, describe, expect, it, vi } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema, normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { TeamCreateInputV1Schema, TeamRefInputV1Schema, TeamCreationResultV1Schema } from '@happier-dev/protocol/teams';
import { addedHomeAnswerField, homeActionsForAnswerTransport, homeActionTransportExample } from '../../../../../../packages/protocol/testkit/homeAnswers/actionTransportExamples';
import { teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createHomeDomainActionExecutorForScope } from './homeDomainActions';
import { requestHomeDomain } from './homeServerActionTransport';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const scope = { serverId: 'test-home', accountId: 'account' };

beforeAll(async () => { await loadSyncSingletonForTests(); });

describe('Home Action answer transport', () => {
    it.each(homeActionsForAnswerTransport)('reads an additive %s answer', async id => {
        const { schema, expected, exact, extended } = homeActionTransportExample(id);
        const requestAuthority = { assertCurrent() {}, request: async () => Response.json(extended) };
        const effect = getActionSpec(id).sideEffectClass === 'read' ? 'read' : 'write';
        const answer = await requestHomeDomain({
            scope, path: `/test/${id}`, input: undefined, schema, requestAuthority, effect,
        });
        if (exact) expect(answer).toMatchObject({
            ok: false, failure: { kind: effect === 'read' ? 'invalid' : 'outcome_unknown', retryable: false },
        });
        else expect(answer).toEqual({ ok: true, value: expected });
    });

    it('creates one Team, then uses its reduced answer to reopen it', async () => {
        await homes.reset();
        const serverId = await homes.addHome({ serverUrl: 'https://additive.example', name: 'Home', accountId: 'account', active: false });
        await setActiveServerId(serverId, { scope: 'device' });
        const teams = new Map<string, ReturnType<typeof teamSummaryFixture>>();
        const request = vi.fn(async (path: string, init?: RequestInit) => {
            const json: unknown = JSON.parse(String(init?.body));
            if (path === '/v1/teams/create') {
                const input = TeamCreateInputV1Schema.parse(json);
                const team = teamSummaryFixture({ id: `team-${teams.size + 1}`, name: input.name });
                teams.set(team.id, team);
                return Response.json({ ...team, [addedHomeAnswerField]: true }, { status: 201 });
            }
            expect(path).toBe('/v1/teams/get');
            const { teamId } = TeamRefInputV1Schema.parse(json);
            return Response.json({ ...teams.get(teamId), [addedHomeAnswerField]: true });
        });
        const executor = createActionExecutor({
            homeDomainAction: createHomeDomainActionExecutorForScope({ serverId, accountId: 'account' }, undefined, undefined, { request, assertCurrent() {} }),
            readActionsSettings: context => normalizeActionsSettingsV1(context.actionsSettings),
        } as ActionExecutorDeps);
        const context = {
            surface: 'ui', authority: 'present_user', serverId, runtimeAccountId: 'account', actionCaller: { kind: 'host' },
            actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'teams.create': ['ui'] } }),
        } as const;
        const input = { v: 1, name: 'Platform', requestKey: 'one-create' };
        const rejected = await executor.execute('teams.create', { ...input, [addedHomeAnswerField]: true }, context);
        expect(rejected.ok).toBe(false);
        expect(request).not.toHaveBeenCalled();
        const created = await executor.execute('teams.create', input, context);
        expect(teams.size).toBe(1);
        expect(created).toMatchObject({ ok: true, result: { id: 'team-1', name: 'Platform' } });
        if (!created.ok) throw new Error(created.errorCode);
        expect(created.result).not.toHaveProperty(addedHomeAnswerField);
        const team = TeamCreationResultV1Schema.parse(created.result);
        expect(await executor.execute('teams.get', { v: 1, teamId: team.id }, context))
            .toMatchObject({ ok: true, result: { id: 'team-1' } });
        expect(request).toHaveBeenCalledTimes(2);
    });
});
