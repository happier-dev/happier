import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecuteFailureError, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { isApprovalRequestV2InFlightStatus } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import {
    DiscussionCreateResultV1Schema, DiscussionInviteResultV1Schema, DiscussionPostResultV1Schema,
    DiscussionReadResultV1Schema, type DiscussionInviteInputV1,
} from '@happier-dev/protocol/discussions/actions';
import { isDiscussionCrewParticipantLaunch } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import { DiscussionParticipantsListResponseV1Schema } from '@happier-dev/protocol/discussions/participants';
import { PROFILE_CREATE_ACTION_ID_V1, PROFILE_READ_ACTION_ID_V1 } from '@happier-dev/protocol/profiles/profileActionIdsV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { SessionListActionResultV1Schema } from '@happier-dev/protocol/sessions/awareness/action';
import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { CREW_CREATE_ACTION_ID_V1, CREW_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/sessions/crews/crewActionIdsV1';
import { CrewActionOutputSchemasV1 } from '@happier-dev/protocol/sessions/crews/crewActionsV1';
import { CrewArtifactV1Schema } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';

import { createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'discussion-crew-invite' });
type Execute = (actionId: ActionId, input: unknown) => Promise<ActionExecuteResult>;
type ModelInvite = Extract<DiscussionInviteInputV1, { participant: { kind: 'model' } }>;

function accepted(result: ActionExecuteResult) {
    if (!result.ok) throw createActionExecuteFailureError(result);
    return result.result;
}

function textContent(text: string) {
    return { v: 1, parts: [{ t: 'text', text }] };
}

it.each(['plain', 'e2ee'] as const)('starts only the addressed Discussion Crew row and recovers its slot (%s)', async mode => {
    const testDir = run.testDir(mode);
    const fixture = await startTeamSetupFFixture({
        testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
        ...(mode === 'plain' ? {
            daemonAuthentication: 'existing-terminal',
            serverEnv: {
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
            },
        } : {}),
    });
    onTestFinished(() => fixture.stop());
    const accountOptions = mode === 'plain' ? { encryptionMode: 'plain' as const } : {};
    const [owner, peer, vendor] = await Promise.all([
        fixture.createAccount('Discussion owner', accountOptions),
        fixture.createAccount('Discussion peer', accountOptions),
        createIsolatedFakeClaudeControlShim({
            testDir: join(testDir, 'agent'), captureEnvironmentKeys: [],
            logFullStdin: true, captureStartupInstructions: true,
        }),
    ]);
    expect((await fixture.claimHomeOwner(owner)).result.status).toBe('claimed');
    const home = fixture.server.baseUrl;
    const [ownerId, peerId] = await Promise.all([
        fetchAccountId(home, owner.credentials.token),
        fetchAccountId(home, peer.credentials.token),
        setUsername(home, owner.credentials.token, 'discussion_crew_owner'),
        setUsername(home, peer.credentials.token, 'discussion_crew_peer'),
    ]);
    await addFriend(home, owner.credentials.token, peerId);
    await addFriend(home, peer.credentials.token, ownerId);
    const machine = await fixture.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: vendor.executablePath } });
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
    const targetKey = buildBackendTargetKeyV2(agentTarget);
    const presetDirectory = join(machine.workspaceDir, 'sales-review');
    const approvedDirectory = join(machine.workspaceDir, 'approved-territory');
    await Promise.all([mkdir(presetDirectory), mkdir(approvedDirectory)]);
    const inviterPlace = { machineId: machine.target.machineId, directory: { kind: 'path', path: machine.workspaceDir } } as const;
    const differentPlace = { ...inviterPlace, machineId: randomUUID() };
    const presetId = randomUUID();
    const presetName = 'Edit-capable sales Preset';
    const lead = { rowId: 'lead', label: 'Sales coordinator', as: 'session' as const, job: 'Coordinate sales reviews.' };
    const roleOnly = (rowId: string, label: string) => ({
        rowId, label, as: 'session' as const, roleId: 'assistant',
        job: `Investigate the ${rowId} sales evidence.`,
        instructions: `Use the private ${rowId} sales ledger.`,
    });
    const member = (rowId: string, label: string) => ({
        ...roleOnly(rowId, label), setup: { kind: 'preset' as const, presetId, presetName },
    });
    const first = roleOnly('first-review', 'Sales reviewer');
    const simultaneous = member('simultaneous-review', 'Retention reviewer');
    const removed = member('removed-review', 'Returns reviewer');
    const lost = member('lost-start-answer', 'Forecast reviewer');
    const eager = member('eager-start', 'Margin reviewer');
    const approved = roleOnly('approved-start', 'Territory reviewer');
    const withoutPlace = roleOnly('without-place', 'Unplaced reviewer');
    const background = { rowId: 'aggregate-sales', label: 'Sales aggregator', as: 'subagent' as const, job: 'Summarize sales.' };
    const crew = CrewArtifactV1Schema.parse({
        name: 'Falling sales Crew', lead, members: [first, simultaneous, removed, lost, eager, approved, withoutPlace, background],
    });
    const listSessions = async (execute: Execute) => SessionListActionResultV1Schema.parse(
        accepted(await execute('session.list', { query: {
            v: 1, storage: 'active', includeInactive: true, scope: 'all_accessible', attention: 'any',
            audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] },
        } })),
    ).sessions;
    const roster = async (execute: Execute, discussionId: string) => DiscussionParticipantsListResponseV1Schema.parse(
        accepted(await execute('discussion.participants.list', { discussionId })),
    ).participants.flatMap(row => 'sessionId' in row ? [row] : []);
    const confirmBirth = async (sessionId: string, row: ReturnType<typeof roleOnly>, directory = presetDirectory) => {
        const metadata = await owner.readSessionMetadata(sessionId);
        expect(metadata).toMatchObject({
            machineId: machine.target.machineId, path: directory, permissionMode: 'read-only',
        });
        const roles = readSessionRolesV1(metadata);
        expect(roles?.crew).toBeUndefined();
        expect(roles).toMatchObject({
            roleId: row.roleId, notes: '',
            startedCrewRow: { rowId: row.rowId, title: row.label, job: row.job, instructions: row.instructions, crewName: crew.name },
        });
        expect(readSessionCreationCorrespondence(metadata)?.recipe.requestedPermissionMode).toBe('read-only');
    };
    const readPrompt = (prompt: string) => waitForFakeClaudeUserText(vendor.logPath, text => text.includes(prompt));
    const promptCount = async (prompt: string) => (await readFakeClaudeLogEvents(vendor.logPath))
        .filter(event => event.type === 'sdk_stdin' && event.hasUserText === true
            && typeof event.userText === 'string' && event.userText.includes(prompt)).length;
    const getDiscussion = async (discussionId: string) => DiscussionReadResultV1Schema.parse(
        accepted(await owner.executeAsPerson('discussion.read', { discussionId })),
    );

    const { discussionId, reservation, saved } = await owner.withPersonActionClient(async execute => {
        const now = Date.now();
        expect(accepted(await execute(PROFILE_CREATE_ACTION_ID_V1, { expectedRevision: 'absent', profile: {
            v: SESSION_PRESET_BODY_VERSION, id: presetId, name: presetName, createdAt: now, updatedAt: now,
            preferredAgentTargetKey: targetKey, defaultPermissionModeByTargetKey: { [targetKey]: 'yolo' },
            placement: { fixed: machine.target, directory: presetDirectory },
        } }))).toMatchObject({ status: 'updated', id: presetId });
        expect(accepted(await execute(PROFILE_READ_ACTION_ID_V1, { id: presetId }))).toMatchObject({
            status: 'present', profile: { defaultPermissionModeByTargetKey: { [targetKey]: 'yolo' } },
        });
        const saved = CrewActionOutputSchemasV1[CREW_CREATE_ACTION_ID_V1].parse(
            accepted(await execute(CREW_CREATE_ACTION_ID_V1, { crew })),
        );
        const { discussion: { id: discussionId } } = DiscussionCreateResultV1Schema.parse(
            accepted(await execute('discussion.create', {
                title: 'Falling sales', firstMessage: { content: textContent('Review the sales results.') },
            })),
        );
        const reservation = (row: typeof first | typeof background): ModelInvite => ({
            discussionId, participant: { kind: 'model', participantSlotId: randomUUID(), launch: {
                kind: 'crew_member', crewId: saved.crewId, crewRowId: row.rowId,
                display: { name: row.label, agentIdentity: agentTarget.identity },
            } },
        });
        const invitations = [first, simultaneous, removed].map(reservation);
        for (const [index, invite] of invitations.entries()) {
            const result = DiscussionInviteResultV1Schema.parse(accepted(await execute('discussion.invite', invite)));
            expect(result.modelParticipant).toMatchObject({ participant: {
                kind: 'model', participantSlotId: invite.participant.participantSlotId,
            }, launch: { crewRowId: [first, simultaneous, removed][index]?.rowId }, sessionId: null });
            expect(result.sessionStart).toBeUndefined();
        }
        expect(await roster(execute, discussionId)).toHaveLength(3);
        expect(await listSessions(execute)).toEqual([]);
        accepted(await execute('discussion.access.grants.set', {
            discussionId, principal: { kind: 'account', accountId: peerId }, accessLevel: 'edit',
        }));
        return { discussionId, reservation, saved };
    });

    const publicRoster = await roster(peer.executeAsPerson, discussionId);
    expect(publicRoster).toHaveLength(3);
    const peerTarget = publicRoster.find(row => 'display' in row && row.display.name === removed.label);
    expect(peerTarget).toMatchObject({ sessionId: null, display: { name: removed.label } });
    if (!peerTarget) throw new Error('The peer roster is missing the reserved Crew member');
    const peerStart = reservation(removed);
    expect(await peer.executeAsPerson('discussion.invite', {
        ...peerStart, startNow: true,
        participant: { ...peerStart.participant, participantSlotId: peerTarget.participant.participantSlotId },
    })).toMatchObject({ ok: false, errorCode: 'discussion_idempotency_conflict' });
    expect(await roster(peer.executeAsPerson, discussionId)).toEqual(publicRoster);
    const publicResponse = JSON.stringify(publicRoster);
    for (const privateFact of [saved.crewId, removed.rowId, presetId, presetName, machine.target.machineId, presetDirectory, removed.instructions]) {
        expect(publicResponse).not.toContain(privateFact);
    }

    await owner.withPersonActionClient(async execute => {
        const readReserved = async (rowId: string) => {
            const row = (await roster(execute, discussionId)).find(item =>
                'launch' in item && isDiscussionCrewParticipantLaunch(item.launch) && item.launch.crewRowId === rowId);
            if (!row || !('launch' in row)) throw new Error(`The reserved Crew member is missing (${rowId})`);
            return row;
        };
        const activate = async (row: Awaited<ReturnType<typeof readReserved>>, placementFallback: typeof inviterPlace | null = inviterPlace) => {
            const result = await execute('discussion.invite', { discussionId, participant: {
                ...row.participant, launch: row.launch,
            }, answerPolicy: row.answerPolicy, startNow: true, ...(placementFallback ? { placementFallback } : {}) });
            if (!result.ok) return result;
            const value = DiscussionInviteResultV1Schema.parse(result.result);
            return { ok: true as const, result: value };
        };
        const boundSession = async (row: Awaited<ReturnType<typeof readReserved>>) => {
            if (row.sessionId) return row.sessionId;
            const result = await activate(row);
            if (!result.ok) throw Object.assign(new Error(JSON.stringify({ code: result.errorCode, failureCause: result.failureCause, effectAttempted: result.effectAttempted })), result);
            const sessionId = result.result.modelParticipant?.sessionId;
            if (!sessionId) throw new Error(`The Crew row did not bind in the start answer (${result.result.sessionStart?.type})`);
            return sessionId;
        };
        // The App resolves the slot via the invitation Action before committing the addressed post.
        const post = async (sessionId: string, prompt: string, localId = randomUUID()) =>
            DiscussionPostResultV1Schema.parse(accepted(await execute('discussion.post', {
                discussionId, localId, content: { v: 1, parts: [
                    { t: 'mention', participant: { kind: 'session', sessionId } }, { t: 'text', text: ` ${prompt}` },
                ] },
            })));

        expect(await listSessions(execute)).toEqual([]);
        accepted(await execute('discussion.invite', reservation(withoutPlace)));
        const unplacedSlot = await readReserved(withoutPlace.rowId);
        expect(await activate(unplacedSlot, null)).toMatchObject({
            ok: false, errorCode: 'target_unavailable', effectAttempted: false,
        });
        expect(await readReserved(withoutPlace.rowId)).toEqual(unplacedSlot);
        expect(await listSessions(execute)).toEqual([]);
        const firstSessionId = await boundSession(await readReserved(first.rowId));
        await confirmBirth(firstSessionId, first, machine.workspaceDir);
        expect(await listSessions(execute)).toHaveLength(1);
        const firstPrompt = 'What does the sales evidence show?';
        await post(firstSessionId, firstPrompt);
        await readPrompt(firstPrompt);
        const repeat = await boundSession(await readReserved(first.rowId));
        expect(repeat).toBe(firstSessionId);
        const secondPrompt = 'What would change your conclusion?';
        await post(repeat, secondPrompt);
        await readPrompt(secondPrompt);
        expect(await promptCount(firstPrompt)).toBe(1);
        expect(await listSessions(execute)).toHaveLength(1);

        const concurrentSlot = await readReserved(simultaneous.rowId);
        const prompts = ['Compare this quarter with last quarter.', 'Compare new and returning customers.'];
        const [left, right] = await Promise.all(prompts.map(async prompt => {
            const sessionId = await boundSession(concurrentSlot);
            await post(sessionId, prompt);
            return sessionId;
        }));
        expect(right).toBe(left);
        await confirmBirth(left, simultaneous);
        for (const prompt of prompts) await readPrompt(prompt);
        expect(await listSessions(execute)).toHaveLength(2);

        accepted(await execute(CREW_UPDATE_ACTION_ID_V1, {
            crewId: saved.crewId, expectedRevision: saved.revision,
            crew: { ...crew, members: crew.members.filter(row => row.rowId !== removed.rowId) },
        }));
        const removedSlot = await readReserved(removed.rowId);
        expect(await activate(removedSlot)).toMatchObject({ ok: false, errorCode: 'crew_row_unavailable' });
        expect(await readReserved(removed.rowId)).toMatchObject({ participant: removedSlot.participant, sessionId: null });

        accepted(await execute('discussion.invite', reservation(background)));
        expect(await activate(await readReserved(background.rowId))).toMatchObject({
            ok: false, errorCode: 'crew_row_wrong_run_kind',
        });
        expect(await listSessions(execute)).toHaveLength(2);

        accepted(await execute('discussion.invite', reservation(lost)));
        const lostSlot = await readReserved(lost.rowId);
        // Discard the real completed start at the caller boundary before sending the draft.
        // On retry the caller knows only the pre-start slot and original draft.
        await boundSession(lostSlot);
        const committedBirth = await readReserved(lost.rowId);
        expect(committedBirth.sessionId).toBeTruthy();
        expect(await listSessions(execute)).toHaveLength(3);
        const recoveredSessionId = await boundSession(lostSlot);
        expect(recoveredSessionId).toBe(committedBirth.sessionId);
        await confirmBirth(recoveredSessionId, lost);
        const recoveredPrompt = 'Which regions explain the forecast variance?';
        const localId = randomUUID();
        const recoveredPost = await post(recoveredSessionId, recoveredPrompt, localId);
        await readPrompt(recoveredPrompt);
        expect(await post(recoveredSessionId, recoveredPrompt, localId)).toMatchObject({
            message: { id: recoveredPost.message.id },
        });
        expect(await promptCount(recoveredPrompt)).toBe(1);
        expect(await listSessions(execute)).toHaveLength(3);

        const eagerResult = DiscussionInviteResultV1Schema.parse(
            accepted(await execute('discussion.invite', { ...reservation(eager), startNow: true, placementFallback: differentPlace })),
        );
        const eagerSessionId = eagerResult.modelParticipant?.sessionId;
        if (!eagerSessionId) throw new Error('Start now did not return a bound Session');
        await confirmBirth(eagerSessionId, eager);
        const activeSessions = await listSessions(execute);
        expect(activeSessions.map(session => 'id' in session ? session.id : session.sessionId))
            .toContain(eagerSessionId);
        expect(activeSessions).toHaveLength(4);

        const reviewedInvite = { ...reservation(approved), startNow: true,
            placementFallback: { ...inviterPlace, directory: { kind: 'path' as const, path: approvedDirectory } } };
        const filing = accepted(await execute('approval.request.create', {
            actionId: 'discussion.invite', actionArgs: reviewedInvite,
            createdBy: { surface: 'system' }, summary: 'Start the territory reviewer for this Discussion',
        }));
        if (!filing || typeof filing !== 'object' || !('artifactId' in filing) || typeof filing.artifactId !== 'string') {
            throw new Error('Submitting a Crew invitation for approval did not return an artifact ID');
        }
        const { artifactId } = filing;
        const approval = async () => ApprovalRequestGetResultV1Schema.parse(
            accepted(await execute('approval.request.get', { artifactId })),
        ).request;
        expect(await approval()).toMatchObject({ status: 'open' });
        expect((await roster(execute, discussionId)).some(row =>
            row.participant.participantSlotId === reviewedInvite.participant.participantSlotId)).toBe(false);
        expect(await listSessions(execute)).toHaveLength(4);
        accepted(await execute('approval.request.decide', { artifactId, decision: 'approve' }));
        await waitFor(async () => {
            const stored = await approval();
            if (isApprovalRequestV2InFlightStatus(stored.status)) return false;
            expect(stored).toMatchObject({ status: 'executed', execution: { ok: true } });
            return true;
        }, { context: 'approved Crew invitation replay', timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, failFast: true });
        const approvedSessionId = (await readReserved(approved.rowId)).sessionId;
        if (!approvedSessionId) throw new Error('Approved Crew invite did not bind the reviewed row');
        await confirmBirth(approvedSessionId, approved, approvedDirectory);
        expect(await listSessions(execute)).toHaveLength(5);

        const events = await readFakeClaudeLogEvents(vendor.logPath);
        const turns = events.filter(event => event.type === 'sdk_stdin' && event.hasUserText === true);
        expect(turns).toHaveLength(5);
        for (const row of [first, simultaneous, lost]) {
            expect(events.some(event => event.type === 'startup_instructions'
                && typeof event.text === 'string' && event.text.includes(row.instructions))).toBe(true);
        }
    });

    const reopened = await getDiscussion(discussionId);
    expect(reopened.incomplete).toBe(false);
    expect(reopened.messages.filter(message => JSON.stringify(message.content).includes('Which regions explain the forecast variance?')))
        .toHaveLength(1);
    expect((await roster(owner.executeAsPerson, discussionId)).filter(row => row.sessionId !== null)).toHaveLength(5);
});
