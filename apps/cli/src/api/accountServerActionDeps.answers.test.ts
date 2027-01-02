import fastify from 'fastify';
import { expect, it } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { TeamCreateInputV1Schema, TeamRefInputV1Schema, TeamCreationResultV1Schema } from '@happier-dev/protocol/teams';
import { addedHomeAnswerField, homeActionsForAnswerTransport, homeActionTransportExample } from '../../../../packages/protocol/testkit/homeAnswers/actionTransportExamples';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createAccountServerActionDeps, settleAccountServerActionHttpOutput } from './accountServerActionDeps';

it.each(homeActionsForAnswerTransport)('settles an additive %s Home Action answer', id => {
    const { schema, expected, exact, extended } = homeActionTransportExample(id);
    const sideEffectClass = getActionSpec(id).sideEffectClass;
    const settle = () => settleAccountServerActionHttpOutput({
        data: extended, outputSchema: schema, sideEffectClass, homeAnswer: true,
    });
    if (!exact) expect(settle()).toEqual(expected);
    else if (sideEffectClass === 'read' || sideEffectClass === 'none') expect(settle).toThrow();
    else expect(settle()).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
});

it('creates one Team from the CLI, then lets the Agent reopen it', async () => {
    const app = fastify();
    const origin = 'http://home.test';
    const restore = installAxiosFastifyAdapter({ app, origin });
    const example = TeamCreationResultV1Schema.parse(homeActionTransportExample('teams.create').value);
    const teams = new Map<string, unknown>();
    let reads = 0;
    try {
        app.post('/v1/teams/create', async (request, reply) => {
            const input = TeamCreateInputV1Schema.parse(request.body);
            const team = { ...example, id: `team-${teams.size + 1}`, name: input.name };
            teams.set(team.id, team);
            return reply.code(201).send({ ...team, [addedHomeAnswerField]: true });
        });
        app.post('/v1/teams/get', async request => {
            reads++;
            const { teamId } = TeamRefInputV1Schema.parse(request.body);
            return { ...(teams.get(teamId) as object), [addedHomeAnswerField]: true };
        });
        const deps = createAccountServerActionDeps({ token: 'bound', serverId: 'home', serverHttpBaseUrl: origin });
        const { executor } = createCliActionExecutorHarness({
            token: 'bound', sessionId: 'cli-global', serverId: 'home', serverHttpBaseUrl: origin, mode: 'plain', ctx: null,
        }, deps);
        const context = {
            surface: 'cli', authority: 'present_user', serverId: 'home', runtimeAccountId: 'account', actionCaller: { kind: 'host' },
            actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'teams.create': ['cli'] } }),
        } as const;
        const input = { v: 1, name: 'Platform', requestKey: 'one-create' };
        const rejected = await executor.execute('teams.create', { ...input, [addedHomeAnswerField]: true }, context);
        expect(rejected.ok).toBe(false);
        expect(teams.size).toBe(0);
        const created = await executor.execute('teams.create', input, context);
        expect(teams.size).toBe(1);
        expect(created).toMatchObject({ ok: true, result: { id: 'team-1', name: 'Platform' } });
        if (!created.ok) throw new Error(created.errorCode);
        expect(created.result).not.toHaveProperty(addedHomeAnswerField);
        const team = TeamCreationResultV1Schema.parse(created.result);
        expect(await executor.execute('teams.get', { v: 1, teamId: team.id }, {
            ...context, surface: 'agent', authority: 'account_automation',
        })).toMatchObject({ ok: true, result: { id: 'team-1' } });
        expect(reads).toBe(1);
    } finally {
        restore();
        await app.close();
    }
});
