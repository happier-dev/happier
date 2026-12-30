import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { CREW_CREATE_ACTION_ID_V1, CREW_GET_ACTION_ID_V1 } from '@happier-dev/protocol/sessions/crews/crewActionIdsV1';
import { CrewActionOutputSchemasV1 } from '@happier-dev/protocol/sessions/crews/crewActionsV1';
import { CrewArtifactV1Schema } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';

import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchAccountId } from '../../src/testkit/socialFriends';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';

it('starts exactly the selected saved Team Crew row as the member’s standalone Session', async () => {
    const testDir = createRunDirs({ runLabel: 'team-owned-crew-row' }).testDir(randomUUID());
    const fixture = await startTeamSetupFFixture({
        testDir, dbProvider: 'postgres', personActionSurface: 'coreAction',
        observeActionRequests: true, advertiseRequestObservationEndpoint: true,
    });
    try {
        const [author, member, agent] = await Promise.all([
            fixture.createAccount('crew-row-author'),
            fixture.createAccount('crew-row-member'),
            createIsolatedFakeClaudeControlShim({
                testDir: join(testDir, 'agent'), invocationId: 'standalone-crew-row',
                captureEnvironmentKeys: [], logFullStdin: true, captureStartupInstructions: true,
            }),
        ]);
        expect((await fixture.claimHomeOwner(author)).result.status).toBe('claimed');
        const authorId = await fetchAccountId(fixture.server.baseUrl, author.credentials.token);
        const memberId = await fetchAccountId(fixture.server.baseUrl, member.credentials.token);
        expect(memberId).not.toBe(authorId);

        const teamCreated = await author.executeAsPerson('teams.create', {
            v: 1, name: 'Release collaborators', requestKey: randomUUID(), initialOwnerAccountId: authorId,
        });
        if (!teamCreated.ok) throw new Error(`Team creation refused (${teamCreated.errorCode})`);
        const { id: teamId } = TeamSummaryV1Schema.parse(teamCreated.result);
        expect(await author.executeAsPerson('teams.members.add', {
            v: 1, teamId, accountId: memberId, role: 'member', historyAccess: 'all_existing',
        })).toMatchObject({ ok: true });

        const machine = await fixture.enrollDaemon(member, { env: { HAPPIER_CLAUDE_PATH: agent.executablePath } });
        const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
        const placement = {
            executionTarget: machine.target,
            directory: { kind: 'path', path: machine.workspaceDir },
            terminal: { mode: 'plain' },
        };
        const control = await fixture.assertKnownGoodSessionControl(member, machine, { agentTarget, surface: 'person' });
        const controlPrompt = 'Confirm the member’s ordinary Session reaches its Agent.';
        expect(await member.executeAsPerson('session.message.send', {
            sessionId: control.sessionId, message: controlPrompt, reply: 'none',
        })).toMatchObject({ ok: true, result: { status: 'accepted' } });
        await waitForFakeClaudeUserText(agent.logPath, text => text.includes(controlPrompt), { invocationId: 'standalone-crew-row' });

        const lead = {
            rowId: 'release-lead', as: 'session' as const, roleId: 'orchestrator',
            label: 'Release lead', job: 'Coordinate the release.', instructions: 'Consult the lead readiness list.',
        };
        const selected = {
            rowId: 'evidence-reader', as: 'session' as const, roleId: 'assistant',
            label: 'Evidence reader', job: 'Read the release metadata.', instructions: 'Use only the signed evidence index.',
            setup: { kind: 'custom' as const, setup: {
                preferredAgentTargetKey: 'agent:happier.agent.claude/claude',
                defaultPermissionModeByTargetKey: { 'agent:happier.agent.claude/claude': 'read-only' },
            } },
        };
        const background = {
            rowId: 'summarize-evidence', as: 'subagent' as const, label: 'Evidence summary', job: 'Summarize the result.',
        };
        const crew = CrewArtifactV1Schema.parse({ name: 'Release Crew', lead, members: [background, selected] });
        const teamOwner = { kind: 'team', teamId } as const;
        async function createCrew(owner?: typeof teamOwner) {
            const saved = await author.executeAsPerson(CREW_CREATE_ACTION_ID_V1, { ...(owner ? { owner } : {}), crew });
            if (!saved.ok) throw new Error(`Crew creation refused (${saved.errorCode})`);
            return CrewActionOutputSchemasV1[CREW_CREATE_ACTION_ID_V1].parse(saved.result).crewId;
        }
        const crewId = await createCrew(teamOwner);
        expect(await member.executeAsPerson(CREW_GET_ACTION_ID_V1, { crewId })).toMatchObject({
            ok: true, result: { crewId, owner: teamOwner, crew },
        });

        fixture.takeRequestObservations();
        const started = await joinSessionStart(member, fixture.serverId, await member.executeAsPerson('session.spawn_new', {
            ...placement, crewId, crewRowId: selected.rowId,
        }));
        if (!started.ok) {
            throw new Error(`The member’s standalone Crew row was refused (${started.errorCode}); cause=${JSON.stringify(started.failureCause)}`);
        }
        const birth = SessionSpawnNewActionResultV1Schema.parse(started.result);
        if (birth.type !== 'success') throw new Error(`The standalone Crew row settled as ${birth.type}`);

        const sessionCreates = () => fixture.takeRequestObservations()
            .filter(({ method, path }) => method === 'POST' && path === '/v1/sessions');
        expect(sessionCreates()).toHaveLength(1);
        const metadata = await member.readSessionMetadata(birth.sessionId);
        expect(metadata).toMatchObject({ machineId: machine.target.machineId });
        const roles = readSessionRolesV1(metadata);
        expect(roles).toMatchObject({
            roleId: selected.roleId,
            startedCrewRow: {
                rowId: selected.rowId, title: selected.label, job: selected.job,
                instructions: selected.instructions, crewName: crew.name,
            },
        });
        expect(roles?.inheritedFrom).toBeUndefined();
        expect(roles?.crew).toBeUndefined();
        expect(readSessionCreationCorrespondence(metadata)?.recipe.requestedPermissionMode).toBe('read-only');

        const prompt = 'Read the saved release evidence.';
        expect(await member.executeAsPerson('session.message.send', {
            sessionId: birth.sessionId, message: prompt, reply: 'none',
        })).toMatchObject({ ok: true, result: { status: 'accepted' } });
        await waitForFakeClaudeUserText(agent.logPath, text => text.includes(prompt), { invocationId: 'standalone-crew-row' });
        const instructions = (await readFakeClaudeLogEvents(agent.logPath))
            .filter(event => event.type === 'startup_instructions').map(event => event.text).join('\n');
        expect(instructions).toContain(selected.instructions);
        expect(instructions).not.toContain(lead.instructions);
        expect(sessionCreates()).toEqual([]);

        const privateCrewId = await createCrew();
        expect(await member.executeAsPerson('session.spawn_new', { ...placement, crewId: privateCrewId, crewRowId: selected.rowId }))
            .toMatchObject({ ok: false, errorCode: 'crew_not_found' });
        expect(await member.executeAsPerson('session.spawn_new', { ...placement, crewId, crewRowId: 'missing-row' }))
            .toMatchObject({ ok: false, errorCode: 'crew_row_unavailable' });
        expect(await member.executeAsPerson('session.spawn_new', { ...placement, crewId, crewRowId: background.rowId }))
            .toMatchObject({ ok: false, errorCode: 'crew_row_wrong_run_kind' });
        expect(sessionCreates()).toEqual([]);

        const ordinaryCrew = await joinSessionStart(member, fixture.serverId, await member.executeAsPerson('session.spawn_new', {
            ...placement, crewId,
        }));
        if (!ordinaryCrew.ok) throw new Error(`The ordinary Crew start was refused (${ordinaryCrew.errorCode})`);
        const ordinaryBirth = SessionSpawnNewActionResultV1Schema.parse(ordinaryCrew.result);
        if (ordinaryBirth.type !== 'success') throw new Error(`The ordinary Crew start settled as ${ordinaryBirth.type}`);
        expect(readSessionRolesV1(await member.readSessionMetadata(ordinaryBirth.sessionId))).toMatchObject({
            roleId: lead.roleId, startedCrewRow: { rowId: lead.rowId },
        });
        expect(sessionCreates()).toHaveLength(1);
    } finally {
        await fixture.stop();
    }
});
