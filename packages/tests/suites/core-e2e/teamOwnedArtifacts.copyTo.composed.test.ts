import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { BOT_TEMPLATE_DRAFT_ACTION_ID_V1 } from '@happier-dev/protocol/bots/templates/botTemplateActionIdsV1';
import { BotTemplateDraftResultV1Schema, BotTemplateInstantiateResultV1Schema, BotTemplatePreviewResultV1Schema, BotTemplateReleaseResultV1Schema } from '@happier-dev/protocol/bots/templates/botTemplateActionSchemasV1';
import { readBotTemplateInstance } from '@happier-dev/protocol/bots/templates/templateInstanceV1';
import { BotTemplateUpdateApplyResultV1Schema, BotTemplateUpdateDiffResultV1Schema } from '@happier-dev/protocol/bots/templates/templateUpdateActionsV1';
import { isRecord } from '@happier-dev/protocol/common/records';
import { PROFILE_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import { LaunchProfileV2Schema } from '@happier-dev/protocol/profiles/v2/schema';
import { PromptDocReadResultV1Schema } from '@happier-dev/protocol/prompts/library/promptDocV2';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createIsolatedFakeClaudeControlShim, fakeClaudeFixturePath, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'team-owned-artifacts-copy' });
type Account = Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;

describe('Copy to uses the ordinary Session Preset owner', () => {
    let fixture: TeamSetupFFixture;
    let author: Account;
    let reader: Account;
    let teamId: string;

    async function reviewed(account: Account, actionId: ActionId, input: unknown) {
        const result = await account.executeReviewed(actionId, input);
        if (!result.ok) throw new Error(`${actionId} refused: ${result.errorCode}`);
        return result.result;
    }

    beforeAll(async () => {
        fixture = await startTeamSetupFFixture({ testDir: run.testDir('team-owned-artifacts-copy'),
            dbProvider: 'sqlite', observeActionRequests: true });
        [author, reader] = await Promise.all([fixture.createAccount('copy-author'), fixture.createAccount('copy-reader')]);
        const authorId = readAccountIdFromToken(author.credentials.token);
        const readerId = readAccountIdFromToken(reader.credentials.token);
        if (!authorId || !readerId) throw new Error('Copy fixture requires two signed Account identities');
        expect((await fixture.claimHomeOwner(author)).result.status).toBe('claimed');
        teamId = TeamSummaryV1Schema.parse(await reviewed(author, 'teams.create', {
            v: 1, name: 'Release collaborators', requestKey: randomUUID(), initialOwnerAccountId: authorId,
        })).id;
        await reviewed(author, 'teams.members.add', { v: 1, teamId, accountId: readerId,
            role: 'member', historyAccess: 'all_existing' });
    });

    afterAll(async () => fixture?.stop());

    it('saves a personal copy at a new identity and reopens the unchanged original', async () => {
        const now = Date.now();
        const profile = LaunchProfileV2Schema.parse({ v: 2, id: randomUUID(), name: 'Release notes', createdAt: now, updatedAt: now });
        const created = PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.create'].parse(await reviewed(author,
            'launch_profiles.create', { profile, expectedRevision: 'absent' }));
        if (created.status !== 'updated') throw new Error(`Personal Preset creation settled ${created.status}`);
        const get = async (id: string) => PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.read'].parse(
            await reviewed(author, 'launch_profiles.read', { id }));
        const before = await get(profile.id);
        expect(before).toMatchObject({ status: 'present', profile: { id: profile.id, name: profile.name } });
        const newProfileId = randomUUID();
        expect(await reviewed(author, 'launch_profiles.duplicate', { id: profile.id, expectedRevision: created.revision,
            newProfileId, name: 'Release notes copy', now })).toMatchObject({ status: 'updated', id: newProfileId });
        expect(await get(newProfileId)).toMatchObject({ status: 'present', profile: { id: newProfileId, name: 'Release notes copy' } });
        expect(await get(profile.id)).toEqual(before);
    });

    it.fails('creates the selected value-free Preset under the Team and leaves the personal original alone (PC-SPINE U1 and PC-TEAM U1/U2)', async () => {
        // The approved Action family is renamed by the Session Preset producer.
        const create = 'session_presets.create' as ActionId;
        const read = 'session_presets.read' as ActionId;
        const now = Date.now();
        const privateRole = RoleActionOutputSchemasV1['roles.create'].parse(await reviewed(author, 'roles.create', { role: {
            ...BUILT_IN_ROLES_V1.builder, name: 'Private release guide', instructions: 'Read my private release checklist.',
        } }));
        const original = { v: 3, id: randomUUID(), name: 'Private release notes', createdAt: now, updatedAt: now,
            startsAs: { kind: 'role', roleId: privateRole.roleId } };
        expect(await reviewed(author, create, { profile: original, expectedRevision: 'absent' }))
            .toMatchObject({ status: 'updated', id: original.id });
        const before = await reviewed(author, read, { id: original.id });
        const owner = { kind: 'team', teamId };
        const copy = { ...original, id: randomUUID(), name: 'Team release notes', startsAs: { kind: 'role', roleId: 'assistant' } };

        const refused = await reader.executeReviewed(create, { owner, profile: copy, expectedRevision: 'absent' });
        expect(refused.ok).toBe(false);
        fixture.takeRequestObservations();
        expect(await reviewed(author, create, { owner, profile: copy, expectedRevision: 'absent' }))
            .toMatchObject({ status: 'updated', id: copy.id });
        expect(fixture.takeRequestObservations().filter(({ method, path }) => method === 'POST' && path === '/v1/artifacts'))
            .toHaveLength(1);
        expect(await reviewed(reader, read, { id: copy.id })).toMatchObject({ status: 'present', profile: copy });
        expect(await reviewed(author, read, { id: original.id })).toEqual(before);

        const teamBefore = await reviewed(reader, read, { id: copy.id });
        const personal = { ...copy, id: randomUUID(), name: 'My release notes' };
        fixture.takeRequestObservations();
        expect(await reviewed(reader, create, { profile: personal, expectedRevision: 'absent' }))
            .toMatchObject({ status: 'updated', id: personal.id });
        expect(await reviewed(reader, read, { id: personal.id })).toMatchObject({ status: 'present', profile: personal });
        expect(await reviewed(reader, read, { id: copy.id })).toEqual(teamBefore);
        expect(fixture.takeRequestObservations().filter(({ method, path }) => method === 'POST' && path === '/v1/artifacts'))
            .toHaveLength(1);
    });

    it.fails('admits only a destination-readable Role when making another Crew and lets a member start it (Team U3 and Presets and Crews U3/U12)', async () => {
        const create = 'crews.create' as ActionId;
        const read = 'crews.get' as ActionId;
        async function createCrew(account: Account, input: unknown): Promise<string> {
            const result = await reviewed(account, create, input);
            if (!isRecord(result) || typeof result.crewId !== 'string') throw new Error('Crew creation omitted its identity');
            return result.crewId;
        }
        const { roleId } = RoleActionOutputSchemasV1['roles.create'].parse(await reviewed(author, 'roles.create', { role: {
            ...BUILT_IN_ROLES_V1.builder, name: 'Private Crew instructions', instructions: 'Consult my private readiness list.',
        } }));
        const lead = { rowId: randomUUID(), as: 'session', roleId, label: 'Release lead', job: 'Check the release evidence' };
        const original = { name: 'Private release Crew', lead, members: [] };
        const originalId = await createCrew(author, { crew: original });
        const originalRead = await reviewed(author, read, { crewId: originalId });
        const owner = { kind: 'team', teamId };
        const attempt = { owner, crew: { ...original, name: 'Team release Crew' } };
        fixture.takeRequestObservations();
        expect(await author.executeReviewed(create, attempt)).toMatchObject({ ok: false,
            errorCode: expect.stringMatching(/(?:role.*(?:not_shared|unavailable)|not_shared)/) });
        expect(fixture.takeRequestObservations().filter(({ method, path }) => method === 'POST' && path === '/v1/artifacts'))
            .toEqual([]);

        const selected = { ...attempt, crew: { ...attempt.crew, lead: { ...lead, roleId: 'assistant' } } };
        expect(await reader.executeReviewed(create, selected)).toMatchObject({ ok: false });
        fixture.takeRequestObservations();
        const copyId = await createCrew(author, selected);
        expect(copyId).not.toBe(originalId);
        expect(fixture.takeRequestObservations().filter(({ method, path }) => method === 'POST' && path === '/v1/artifacts'))
            .toHaveLength(1);
        expect(await reviewed(reader, read, { crewId: copyId })).toMatchObject({ crew: selected.crew });
        expect(await reviewed(author, read, { crewId: originalId })).toEqual(originalRead);

        const readerMachine = await fixture.enrollDaemon(reader, { env: { HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath() } });
        const created = await reader.executeAsPerson('session.spawn_new', { crewId: copyId,
            executionTarget: readerMachine.target, directory: { kind: 'path', path: readerMachine.workspaceDir },
            terminal: { mode: 'plain' } });
        if (!created.ok) throw new Error(`The copy recipient could not start the Crew: ${created.errorCode}`);
        const birth = SessionSpawnNewActionResultV1Schema.parse(created.result);
        if (birth.type !== 'success') throw new Error(`The copy recipient's Crew birth settled ${birth.type}`);
        expect(await reader.readSessionMetadata(birth.sessionId)).toMatchObject({ machineId: readerMachine.target.machineId });
    });

    describe('release-bound Bot template', () => {
        let machine: Awaited<ReturnType<TeamSetupFFixture['enrollDaemon']>>;
        let original: ReturnType<typeof BotTemplateDraftResultV1Schema.parse>;
        let nativeLog: string;
        const content = { v: 1, identity: { name: 'Release evidence Bot', description: '' },
            instructions: { markdown: 'Read the release evidence before reporting.' }, memoryRules: [], skills: [],
            needs: { software: [], connectedAccounts: [], mcpServers: [] } };

        async function startDraftSource() {
            const started = await author.executeAsPerson('session.spawn_new', { executionTarget: machine.target,
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' } });
            if (!started.ok) throw new Error(`Bot template source refused: ${started.errorCode}`);
            const birth = SessionSpawnNewActionResultV1Schema.parse(started.result);
            if (birth.type !== 'success') throw new Error(`Bot template source settled ${birth.type}`);
            return { serverId: fixture.serverId, sessionId: birth.sessionId };
        }

        beforeAll(async () => {
            const shim = await createIsolatedFakeClaudeControlShim({ testDir: join(run.testDir('release-bound-bot'), 'agent'),
                invocationId: 'release-bound-bot', captureEnvironmentKeys: [], logFullStdin: true });
            nativeLog = shim.logPath;
            machine = await fixture.enrollDaemon(author, { env: { HAPPIER_CLAUDE_PATH: shim.executablePath } });
            const sourceSessionRef = await startDraftSource();
            const drafted = await author.executeAsPerson(BOT_TEMPLATE_DRAFT_ACTION_ID_V1, { sourceSessionRef, content });
            if (!drafted.ok) throw new Error(`Personal draft refused: ${drafted.errorCode}`);
            original = BotTemplateDraftResultV1Schema.parse(drafted.result);
        }, 0);

        it('returns an unreleased personal draft through the Bot template Action', async () => {
            expect(original.summary.identity).toEqual(content.identity);
            expect(await author.executeAsPerson('template.preview', { source: { kind: 'artifact', serverId: fixture.serverId,
                artifactId: original.draftArtifactId } })).toMatchObject({ ok: false, errorCode: 'invalid_request' });
        });

        async function releaseBotTemplate(firstTask: string, recipientAccountId?: string) {
            const draft = BotTemplateDraftResultV1Schema.parse(await reviewed(author, BOT_TEMPLATE_DRAFT_ACTION_ID_V1, {
                sourceSessionRef: await startDraftSource(), content: { ...content, firstTask },
            }));
            const released = BotTemplateReleaseResultV1Schema.parse(await reviewed(author, 'template.release', {
                draftArtifactId: draft.draftArtifactId, expectedRevision: draft.revision, version: '1.0.0', changelog: '',
                ...(recipientAccountId ? { share: { recipients: [{ kind: 'account', accountId: recipientAccountId }] } } : {}),
            }));
            const source = { kind: 'artifact' as const, serverId: fixture.serverId, artifactId: released.artifactId };
            return { draft, released, source };
        }

        async function startReleasedBot(account: Account, { source, released }: Awaited<ReturnType<typeof releaseBotTemplate>>,
            recipientMachine = machine) {
            fixture.takeRequestObservations();
            const instantiated = await account.executeAsPerson('template.instantiate', {
                source,
                expectedVersion: released.release.version, expectedRevision: released.revision,
                creation: { creationKey: randomUUID(), executionTarget: recipientMachine.target,
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                    directory: { kind: 'path', path: recipientMachine.workspaceDir }, permissionMode: 'default' },
            });
            if (!instantiated.ok) throw new Error(`Released Bot refused: ${instantiated.errorCode}`);
            const birth = BotTemplateInstantiateResultV1Schema.parse(instantiated.result);
            if (birth.type !== 'success') throw new Error(`Released Bot birth settled ${birth.type}`);
            expect(birth.initialInput.status).toBe('accepted');
            expect(fixture.takeRequestObservations().filter(({ method, path }) => method === 'POST' && path === '/v1/sessions'))
                .toHaveLength(1);
            return birth;
        }

        async function readBotInstance(account: Account, sessionId: string) {
            const metadata = await account.readSessionMetadata(sessionId);
            expect(metadata).toMatchObject({ bot: { kind: 'bot' } });
            return readBotTemplateInstance(isRecord(metadata.work) ? metadata.work.templateInstance : undefined);
        }

        it('creates one signed Bot with the accepted release and initial onboarding input', async () => {
            const offer = await releaseBotTemplate('Check the prepared release evidence.');
            const birth = await startReleasedBot(author, offer);
            expect(await readBotInstance(author, birth.sessionId)).toMatchObject({
                source: offer.source, acceptedVersion: offer.released.release.version,
            });
        });

        it('reviews a shared Bot update against the private base and keeps the recipient edit on apply', async () => {
            const readerId = readAccountIdFromToken(reader.credentials.token);
            if (!readerId) throw new Error('The Bot recipient must be an independent signed Account');
            const recipientMachine = await fixture.enrollDaemon(reader);
            const firstTask = 'Check the prepared release evidence shared with the recipient.';
            const offer = await releaseBotTemplate(firstTask, readerId);
            const visible = BotTemplatePreviewResultV1Schema.parse(await reviewed(reader, 'template.preview', { source: offer.source }));
            expect(visible.release.content.firstTask).toBe(firstTask);
            const birth = await startReleasedBot(reader, offer, recipientMachine);
            const instance = await readBotInstance(reader, birth.sessionId);
            expect(instance).toMatchObject({ source: offer.source, acceptedVersion: offer.released.release.version });
            if (!instance) throw new Error('The recipient Bot did not retain its accepted base');
            expect(instance.acceptedBase.artifactId).not.toBe(offer.source.artifactId);
            const acceptedBase = { kind: 'artifact', ...instance.acceptedBase };
            expect(BotTemplatePreviewResultV1Schema.parse(await reviewed(reader, 'template.preview', { source: acceptedBase })).release)
                .toEqual(visible.release);
            expect(await author.executeAsPerson('template.preview', { source: acceptedBase }))
                .toMatchObject({ ok: false, errorCode: 'artifact_not_found' });

            const sessionRef = { serverId: fixture.serverId, sessionId: birth.sessionId };
            const current = BotTemplateUpdateDiffResultV1Schema.parse(await reviewed(reader, 'template.updates.diff', { sessionRef }));
            if (!current.instructions) throw new Error('The Bot did not retain its installed instructions');
            const { ref, title, revision } = current.instructions;
            const mine = 'Check the recipient evidence before reporting.';
            await reviewed(reader, 'prompt_doc.update', { artifactId: ref.artifactId, title, expectedRevision: revision, markdown: mine });

            const nextTask = 'Check the release evidence and flag changes since the last review.';
            const theirs = 'Read the release evidence and summarize changes before reporting.';
            const edited = BotTemplateDraftResultV1Schema.parse(await reviewed(author, BOT_TEMPLATE_DRAFT_ACTION_ID_V1, {
                sourceSessionRef: offer.draft.sourceSessionRef, draftArtifactId: offer.draft.draftArtifactId,
                expectedRevision: offer.draft.revision, content: { ...content, instructions: { markdown: theirs }, firstTask: nextTask },
            }));
            const updated = BotTemplateReleaseResultV1Schema.parse(await reviewed(author, 'template.release', {
                draftArtifactId: edited.draftArtifactId, expectedRevision: edited.revision, version: '1.1.0', changelog: 'Review changes.',
            }));
            expect(updated.artifactId).toBe(offer.source.artifactId);
            fixture.takeRequestObservations();
            const review = BotTemplateUpdateDiffResultV1Schema.parse(await reviewed(reader, 'template.updates.diff', { sessionRef }));
            expect(review).toMatchObject({ offer: 'available', instance, acceptedSuggestions: { firstTask },
                upstream: { release: { version: updated.release.version, content: { firstTask: nextTask } } } });
            expect(await readBotInstance(reader, birth.sessionId)).toEqual(instance);
            expect(fixture.takeRequestObservations().filter(({ method, path }) => (
                (method === 'POST' && (path === '/v1/sessions' || path === '/v1/artifacts')) ||
                (['PATCH', 'PUT', 'DELETE'].includes(method) && path.startsWith('/v1/artifacts/'))
            ))).toEqual([]);

            const instructions = review.instructions;
            if (!instructions) throw new Error('The release review lost the installed instructions');
            const conflict = instructions.comparison.segments.find(segment => segment.kind === 'conflict');
            if (!conflict) throw new Error('Review did not show the conflicting recipient and author edits');
            expect(conflict).toMatchObject({ base: content.instructions.markdown, mine, theirs });
            const applied = BotTemplateUpdateApplyResultV1Schema.parse(await reviewed(reader, 'template.updates.apply', {
                sessionRef, expectedVersion: review.upstream.release.version, expectedRevision: review.upstream.revision,
                instructions: { expectedRevision: instructions.revision, choices: { [String(conflict.index)]: 'mine' } },
            }));
            expect(applied).toMatchObject({ acceptedVersion: updated.release.version, kept: ['instructions'] });
            expect(await readBotInstance(reader, birth.sessionId)).toMatchObject({ acceptedVersion: updated.release.version });
            expect(PromptDocReadResultV1Schema.parse(await reviewed(reader, 'prompt_doc.get', { artifactId: ref.artifactId })))
                .toMatchObject({ markdown: mine, revision: instructions.revision });
        });

        it.fails('delivers the released first-task choice to the native Bot onboarding turn (PC-CORE-S1 U2)', async () => {
            const firstTask = 'Prepare the release evidence for the next review.';
            const birth = await startReleasedBot(author, await releaseBotTemplate(firstTask));
            await waitForFakeClaudeUserText(nativeLog, prompt => prompt.includes('host-owned onboarding kickoff') && prompt.includes(firstTask));
            await waitFor(async () => (await fetchSessionV2(fixture.server.baseUrl, author.auth.token, birth.sessionId))
                .latestTurnStatus === 'completed', { context: 'the released Bot completes its native onboarding' });
        });

        it.fails('copies portable template content as a new Team draft without creating a release (PC-TEAM U2)', async () => {
            const sourceSessionRef = await startDraftSource();
            fixture.takeRequestObservations();
            const drafted = await author.executeAsPerson(BOT_TEMPLATE_DRAFT_ACTION_ID_V1, {
                sourceSessionRef, owner: { kind: 'team', teamId }, content,
            });
            if (!drafted.ok) throw new Error(`Team draft refused: ${drafted.errorCode}`);
            const copy = BotTemplateDraftResultV1Schema.parse(drafted.result);
            expect(copy.draftArtifactId).not.toBe(original.draftArtifactId);
            expect(copy).toMatchObject({ sourceSessionRef, summary: original.summary });
            const writes = fixture.takeRequestObservations().filter(({ method, path }) =>
                ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && path.startsWith('/v1/artifacts'));
            expect(writes).toEqual([expect.objectContaining({ method: 'POST', path: '/v1/artifacts' })]);
            expect(ArtifactActionOutputSchemasV1['artifact.get'].parse(await reviewed(reader, 'artifact.get', {
                artifactId: copy.draftArtifactId,
            })).artifact.id).toBe(copy.draftArtifactId);
            expect(await author.executeAsPerson('template.preview', { source: { kind: 'artifact', serverId: fixture.serverId,
                artifactId: copy.draftArtifactId } })).toMatchObject({ ok: false, errorCode: 'invalid_request' });
        });
    });
});
