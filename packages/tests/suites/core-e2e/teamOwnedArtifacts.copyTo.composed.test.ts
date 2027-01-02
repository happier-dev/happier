// @happier-test-preparation host-native
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import '@happier-tests/ui-action-client';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { applyTeamArtifactReferenceChoicesV1, collectCrewTeamReferencesV1, collectPresetTeamReferencesV1,
    reviewTeamArtifactReferencesV1, type TeamArtifactReferenceV1 } from '@happier-dev/protocol/artifacts/teamArtifactReferenceV1';
import { CrewArtifactV1Schema } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';
import { BOT_TEMPLATE_DRAFT_ACTION_ID_V1 } from '@happier-dev/protocol/bots/templates/botTemplateActionIdsV1';
import { BotTemplateDraftResultV1Schema, BotTemplateInstantiateResultV1Schema, BotTemplatePreviewResultV1Schema, BotTemplateReleaseResultV1Schema } from '@happier-dev/protocol/bots/templates/botTemplateActionSchemasV1';
import { readBotTemplateInstance } from '@happier-dev/protocol/bots/templates/templateInstanceV1';
import { BotTemplateUpdateApplyResultV1Schema, BotTemplateUpdateDiffResultV1Schema } from '@happier-dev/protocol/bots/templates/templateUpdateActionsV1';
import { isRecord } from '@happier-dev/protocol/common/records';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { PROFILE_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import { createProfileDuplicateDraftV1 } from '@happier-dev/protocol/profiles/profileOperations';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { SKILL_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/prompts/library/skills/skillActionSchemasV1';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { readRoleInlineInstructionsV1, roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createIsolatedFakeClaudeControlShim, fakeClaudeFixturePath, waitForFakeClaudeInvocation, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { waitFor } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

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

    async function readPreset(account: Account, id: string) {
        return PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.read'].parse(await reviewed(account, 'launch_profiles.read', { id }));
    }

    function prepareCopy(source: Awaited<ReturnType<typeof readPreset>>, newProfileId: string, name: string, now: number) {
        if (source.status !== 'present') throw new Error(`The source Preset is not open: ${source.status}`);
        // The signed read includes inventory annotations alongside the persisted definition.
        const definition = createStoredReadSchema(LaunchProfileV2Schema).parse(source.profile);
        const draft = createProfileDuplicateDraftV1({ profile: definition, newProfileId, name, now });
        if (draft.status !== 'draft') throw new Error(`Preset authoring could not prepare the copy: ${draft.reason}`);
        return LaunchProfileV2Schema.parse(draft.profile);
    }

    const teamOwner = () => ({ kind: 'team' as const, teamId });
    const rowTitles = { session: 'Session', subagent: 'Subagent' };

    async function createReplacementRole(name: string) {
        const { roleId } = RoleActionOutputSchemasV1['roles.create'].parse(await reviewed(author, 'roles.create', {
            owner: teamOwner(), role: { ...BUILT_IN_ROLES_V1.assistant, name },
        }));
        return { id: roleId, title: name };
    }

    const reviewReferences = (references: readonly TeamArtifactReferenceV1[]) => reviewTeamArtifactReferencesV1({
        teamId, serverId: fixture.serverId, references,
        list: async query => ArtifactActionOutputSchemasV1['artifact.list'].parse(await reviewed(author, 'artifact.list', query)),
    });
    beforeAll(async () => {
        fixture = await startTeamSetupFFixture({ testDir: run.testDir('team-owned-artifacts-copy'),
            dbProvider: 'sqlite', observeActionRequests: true, advertiseRequestObservationEndpoint: true, daemonAuthentication: 'existing-terminal',
            // These signed App Actions share one loopback address in the fixture.
            serverEnv: { HAPPIER_API_RATE_LIMITS_ENABLED: '0' } });
        [author, reader] = await Promise.all([fixture.createAccount('copy-author'), fixture.createAccount('copy-reader')]);
        const authorId = readAccountIdFromToken(author.credentials.token);
        const readerId = readAccountIdFromToken(reader.credentials.token);
        if (!authorId || !readerId) throw new Error('Copy fixture requires two signed Account identities');
        expect((await fixture.claimHomeOwner(author)).result.status).toBe('claimed');
        teamId = TeamCreationResultV1Schema.parse(await reviewed(author, 'teams.create', {
            v: 1, name: 'Release collaborators', requestKey: randomUUID(), initialOwnerAccountId: authorId,
        })).id;
        await reviewed(author, 'teams.members.add', { v: 1, teamId, accountId: readerId,
            role: 'member', historyAccess: 'all_existing' });
    });

    afterAll(async () => fixture?.stop());

    it('lets the author save a private Role reference while refusing member starts without disclosing the Role', async () => {
        const privateName = 'Unshared readiness guide';
        const privateInstructions = 'Keep the unshared readiness checklist to yourself.';
        const { roleId } = RoleActionOutputSchemasV1['roles.create'].parse(await reviewed(author, 'roles.create', {
            role: { ...BUILT_IN_ROLES_V1.builder, name: privateName, instructions: roleInstructionsFromTextV1(privateInstructions) },
        }));
        expect(await reader.executeReviewed('roles.get', { roleId }))
            .toMatchObject({ ok: false, errorCode: 'role_target_unavailable' });
        const [authorMachine, readerMachine] = await Promise.all([
            fixture.enrollDaemon(author), fixture.enrollDaemon(reader),
        ]);
        const now = Date.now();
        const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: randomUUID(),
            name: 'Team release readiness Preset', startsAs: { kind: 'role', roleId }, createdAt: now, updatedAt: now });
        const crew = CrewArtifactV1Schema.parse({ name: 'Team release readiness Crew',
            lead: { rowId: randomUUID(), as: 'session', roleId, label: 'Readiness lead', job: 'Check the release evidence' }, members: [] });
        const save = (action: ActionId, input: unknown) => runCliJson({
            testDir: run.testDir('team-owned-artifacts-copy'), cliHomeDir: authorMachine.homeDir,
            serverUrl: fixture.actionServerApiUrl, webappUrl: fixture.server.baseUrl,
            label: action, env: authorMachine.cliEnv, acceptedExitCodes: [1, 2, 3],
            launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
            args: ['actions', 'invoke', action, '--server-id', authorMachine.cliServerId,
                '--input-json', JSON.stringify(input), '--yes', '--json'],
        });
        const cases = [
            { kind: 'preset', action: 'launch_profiles.create',
                input: { owner: teamOwner(), profile, expectedRevision: 'absent' } },
            { kind: 'crew', action: 'crews.create', input: { owner: teamOwner(), crew } },
        ] as const;
        for (const { kind, action, input } of cases) {
            fixture.takeRequestObservations();
            const saved = await save(action, input);
            const writes = fixture.takeRequestObservations().filter(({ method, path }) => method === 'POST' && path === '/v1/artifacts');
            expect(saved).toMatchObject({ ok: true, kind: 'actions_invoke' });
            expect(writes).toHaveLength(1);

            let readerView: unknown;
            let source: { profileId: string } | { crewId: string };
            if (kind === 'preset') {
                expect(PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.create'].parse(saved.data))
                    .toMatchObject({ status: 'updated', id: profile.id });
                readerView = await readPreset(reader, profile.id);
                expect(readerView).toMatchObject({ status: 'present', profile: { id: profile.id, name: profile.name } });
                source = { profileId: profile.id };
            } else {
                if (!isRecord(saved.data) || typeof saved.data.crewId !== 'string') throw new Error('CLI omitted the Crew identity');
                readerView = await reviewed(reader, 'crews.get', { crewId: saved.data.crewId });
                expect(readerView).toMatchObject({ crewId: saved.data.crewId, crew: { name: crew.name } });
                source = { crewId: saved.data.crewId };
            }

            const start = await reader.executeAsPerson('session.spawn_new', {
                ...source, executionTarget: readerMachine.target, directory: { kind: 'path', path: readerMachine.workspaceDir },
                terminal: { mode: 'plain' },
                ...(kind === 'preset' ? {
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                    connectedServices: { v: 2, bindingsByServiceId: {} },
                } : {}),
            });
            expect(start).toMatchObject({ ok: false, errorCode: 'role_target_unavailable' });
            if ('crewId' in source) {
                expect(start).toMatchObject({ details: { crewId: source.crewId, crewName: crew.name } });
            }
            const memberVisible = JSON.stringify({ readerView, start });
            expect(memberVisible).not.toContain(privateName);
            expect(memberVisible).not.toContain(privateInstructions);
        }
    });

    it('saves a personal copy at a new identity and reopens the unchanged original', async () => {
        const now = Date.now();
        const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: randomUUID(), name: 'Release notes', createdAt: now, updatedAt: now });
        const created = PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.create'].parse(await reviewed(author,
            'launch_profiles.create', { profile, expectedRevision: 'absent' }));
        if (created.status !== 'updated') throw new Error(`Personal Preset creation settled ${created.status}`);
        const before = await readPreset(author, profile.id);
        expect(before).toMatchObject({ status: 'present', profile: { id: profile.id, name: profile.name } });
        const newProfileId = randomUUID();
        const draft = prepareCopy(before, newProfileId, 'Release notes copy', now);
        expect(await reviewed(author, 'launch_profiles.duplicate', { id: profile.id, expectedRevision: created.revision,
            newProfileId, name: 'Release notes copy', now })).toMatchObject({ status: 'updated', id: newProfileId });
        expect(await readPreset(author, newProfileId)).toMatchObject({ status: 'present', profile: draft });
        expect(await readPreset(author, profile.id)).toEqual(before);
    });

    it('names private Preset references and lets a member copy the Team Preset to their own library (Presets and Crews U1/U5 and Team U1/U2)', async () => {
        const create = 'launch_profiles.create' as const;
        const now = Date.now();
        const privateRole = RoleActionOutputSchemasV1['roles.create'].parse(await reviewed(author, 'roles.create', { role: {
            ...BUILT_IN_ROLES_V1.builder, name: 'Private release guide', instructions: roleInstructionsFromTextV1('Read my private release checklist.'),
        } }));
        const privateValue = { name: 'RELEASE_PRIVATE_NOTE', value: 'private-release-value' };
        const original = {
            v: 3, id: randomUUID(), name: 'Private release notes', description: 'Check the release evidence',
            createdAt: now, updatedAt: now, startsAs: { kind: 'role', roleId: privateRole.roleId },
            extraEnvironmentVariables: [privateValue],
        };
        const reopen = (account: Account, id: string) => readPreset(account, id);
        const writes = () => fixture.takeRequestObservations().filter(({ method, path }) =>
            ['POST', 'PATCH', 'PUT', 'DELETE'].includes(method)
            && (path.startsWith('/v1/artifacts') || path.startsWith('/v1/account/settings')));

        expect(await reader.executeReviewed('roles.get', { roleId: privateRole.roleId }))
            .toMatchObject({ ok: false, errorCode: 'role_target_unavailable' });
        expect(await reviewed(author, create, { profile: original, expectedRevision: 'absent' }))
            .toMatchObject({ status: 'updated', id: original.id });
        const before = await reopen(author, original.id);
        expect(before).toMatchObject({ status: 'present', profile: original });
        const owner = { kind: 'team', teamId };
        const draft = prepareCopy(before, randomUUID(), 'Team release notes', now);
        const absent = await reopen(author, draft.id);
        expect(absent).toMatchObject({ status: 'invalid', reason: 'profile-not-found' });
        const replacement = await createReplacementRole('Team release guide');
        const references = await reviewReferences(collectPresetTeamReferencesV1(draft, teamId));
        expect(references).toMatchObject([
            { what: 'environmentVariable', title: privateValue.name, replacements: [] },
            { what: 'role', title: 'Private release guide', replacements: [replacement] },
        ]);
        const selected = { owner, expectedRevision: 'absent', profile: LaunchProfileV2Schema.parse(
            applyTeamArtifactReferenceChoicesV1(draft, references,
                references.map(reference => reference.what === 'role' ? replacement : null), rowTitles)) };
        expect(await reader.executeReviewed(create, selected)).toMatchObject({ ok: false, errorCode: 'artifact_access_forbidden' });
        expect(await reopen(author, draft.id)).toEqual(absent);
        writes();
        expect(await author.executeAsPerson(create, selected)).toMatchObject({ ok: true, result: { status: 'updated', id: draft.id } });
        expect(writes().filter(({ path }) => path !== '/v1/artifacts/read')).toEqual([expect.objectContaining({ method: 'POST', path: '/v1/artifacts' })]);
        const teamBefore = await reopen(reader, draft.id);
        expect(teamBefore).toMatchObject({ status: 'present', profile: {
            id: draft.id, name: draft.name, description: original.description, startsAs: selected.profile.startsAs,
            extraEnvironmentVariables: [],
        }, location: { kind: 'artifact' } });
        if (teamBefore.status !== 'present' || teamBefore.location.kind !== 'artifact') {
            throw new Error('The saved Team copy has no Artifact identity');
        }
        expect(ArtifactActionOutputSchemasV1['artifact.get'].parse(await reviewed(reader, 'artifact.get', {
            artifactId: teamBefore.location.artifactId,
        }))).toMatchObject({ artifact: { artifactId: teamBefore.location.artifactId, owner } });
        expect(JSON.stringify(teamBefore)).not.toContain(privateRole.roleId);
        expect(JSON.stringify(teamBefore)).not.toContain(privateValue.value);
        expect(await reopen(author, original.id)).toEqual(before);

        const personal = prepareCopy(teamBefore, randomUUID(), 'My release notes', now);
        writes();
        expect(await reviewed(reader, create, { profile: personal, expectedRevision: 'absent' }))
            .toMatchObject({ status: 'updated', id: personal.id });
        expect(await reopen(reader, personal.id)).toMatchObject({ status: 'present', profile: personal });
        expect(await reopen(reader, draft.id)).toEqual(teamBefore);
        expect(await reopen(author, original.id)).toEqual(before);

        const machine = await fixture.enrollDaemon(reader);
        const start = await reader.executeAsPerson('session.spawn_new', {
            profileId: draft.id, executionTarget: machine.target,
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' },
            connectedServices: { v: 2, bindingsByServiceId: {} },
        });
        if (!start.ok) throw new Error(`The recipient could not start the copied Preset: ${start.errorCode}`);
        const birth = SessionSpawnNewActionResultV1Schema.parse(start.result);
        if (birth.type !== 'success') throw new Error(`The copied Preset start settled ${birth.type}`);
        const metadata = await reader.readSessionMetadata(birth.sessionId);
        expect(metadata).toMatchObject({ machineId: machine.target.machineId });
        expect(readSessionCreationCorrespondence(metadata)?.recipe.profileId).toBe(draft.id);
    });

    it('names a private Crew Role and lets a member copy and start the Team Crew (Team U3 and Presets and Crews U3/U12)', async () => {
        const create = 'crews.create' as ActionId;
        const read = 'crews.get' as ActionId;
        async function createCrew(account: Account, input: unknown): Promise<string> {
            const result = await reviewed(account, create, input);
            if (!isRecord(result) || typeof result.crewId !== 'string') throw new Error('Crew creation omitted its identity');
            return result.crewId;
        }
        const { roleId } = RoleActionOutputSchemasV1['roles.create'].parse(await reviewed(author, 'roles.create', { role: {
            ...BUILT_IN_ROLES_V1.builder, name: 'Private Crew instructions', instructions: roleInstructionsFromTextV1('Consult my private readiness list.'),
        } }));
        expect(await reviewed(author, 'roles.get', { roleId })).toMatchObject({ roleId });
        expect(await reader.executeReviewed('roles.get', { roleId }))
            .toMatchObject({ ok: false, errorCode: 'role_target_unavailable' });
        const lead = { rowId: randomUUID(), as: 'session', roleId, label: 'Release lead', job: 'Check the release evidence' };
        const original = { name: 'Private release Crew', lead, members: [] };
        const originalId = await createCrew(author, { crew: original });
        const originalRead = await reviewed(author, read, { crewId: originalId });
        expect(originalRead).toMatchObject({ crewId: originalId, crew: original });
        if (!isRecord(originalRead) || !isRecord(originalRead.crew) || !isRecord(originalRead.crew.lead)) {
            throw new Error('The saved Crew has no readable lead');
        }
        const owner = { kind: 'team', teamId };
        const draft = { ...originalRead.crew, name: 'Team release Crew' };
        const replacement = await createReplacementRole('Team Crew guide');
        const crewDraft = CrewArtifactV1Schema.parse(draft);
        const references = await reviewReferences(collectCrewTeamReferencesV1(crewDraft, teamId));
        expect(references).toMatchObject([{ what: 'role', title: 'Private Crew instructions', replacements: expect.arrayContaining([replacement]) }]);
        const selected = { owner, crew: CrewArtifactV1Schema.parse(
            applyTeamArtifactReferenceChoicesV1(crewDraft, references, [replacement], rowTitles)) };
        const creates = () => fixture.takeRequestObservations()
            .filter(({ method, path }) => method === 'POST' && path === '/v1/artifacts');
        const teamCopies = () => reviewed(reader, 'crews.list' as ActionId, { sharedWithTeamId: teamId, search: draft.name });
        const before = await teamCopies();
        expect(before).toMatchObject({ items: [] });

        creates();
        expect(await reader.executeReviewed(create, selected))
            .toMatchObject({ ok: false, errorCode: 'artifact_access_forbidden' });
        expect(await teamCopies()).toEqual(before);
        expect(await reviewed(author, read, { crewId: originalId })).toEqual(originalRead);

        creates();
        const saved = await author.executeAsPerson(create, selected);
        expect(saved).toMatchObject({ ok: true });
        if (!saved.ok || !isRecord(saved.result) || typeof saved.result.crewId !== 'string') {
            throw new Error('Team Crew creation omitted its identity');
        }
        const copyId = saved.result.crewId;
        expect(copyId).not.toBe(originalId);
        expect(creates()).toHaveLength(1);
        expect(await teamCopies()).toMatchObject({ items: [{ crewId: copyId, name: draft.name, owner }] });
        expect(await reviewed(reader, read, { crewId: copyId }))
            .toMatchObject({ crewId: copyId, crew: selected.crew, owner });
        expect(await reviewed(author, read, { crewId: originalId })).toEqual(originalRead);

        const personalId = await createCrew(reader, { crew: { ...selected.crew, name: 'My release Crew' } });
        expect(personalId).not.toBe(copyId);
        expect(await reviewed(reader, read, { crewId: personalId })).toMatchObject({ crewId: personalId, crew: { name: 'My release Crew' } });
        expect(await teamCopies()).toMatchObject({ items: [{ crewId: copyId, name: draft.name, owner }] });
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
        const content = {
            v: 1,
            identity: { name: 'Release evidence Bot', description: '' },
            startsAs: {
                preset: LaunchProfileV2Schema.parse({
                    v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Release evidence Bot', createdAt: 1, updatedAt: 1,
                }),
                role: {
                    name: 'Release evidence Bot', instructions: roleInstructionsFromTextV1('Read the release evidence before reporting.'),
                    runsAs: { kind: 'session' as const }, workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true,
                },
                skills: [],
            },
            memoryRules: [],
            needs: { software: [], connectedAccounts: [], mcpServers: [] },
        };

        async function reopenBotDraft(account: Account, artifactId: string, allowTeamView = false) {
            const expectedAccountId = readAccountIdFromToken(account.credentials.token);
            if (!expectedAccountId) throw new Error('The Bot draft reader is signed out');
            const editorSource = '../../../../apps/ui/sources/sync/ops/actions/botTemplateActionDeps';
            const { readUiBotTemplateAuthorDraft }: typeof import('../../../../apps/ui/sources/sync/ops/actions/botTemplateActionDeps') =
                await import(editorSource);
            return account.withPersonActionClient(() => readUiBotTemplateAuthorDraft({
                serverId: fixture.serverId, artifactId, expectedAccountId, allowTeamView,
            }));
        }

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

        it('reopens a recreated Bot template and delivers its saved Skill to the started Agent', async () => {
            const sourceSessionRef = await startDraftSource();
            await reviewed(author, 'session.bot.set', { sessionId: sourceSessionRef.sessionId, bot: { kind: 'bot' } });
            const initialDraft = BotTemplateDraftResultV1Schema.parse(await reviewed(author, BOT_TEMPLATE_DRAFT_ACTION_ID_V1, {
                sourceSessionRef, content,
            }));
            await reviewed(author, 'artifact.delete', { artifactId: initialDraft.draftArtifactId, expectedRevision: initialDraft.revision });
            const marker = `Saved Skill from the recreated Bot ${randomUUID()}.`;
            async function saveSkill(name: string, instruction: string) {
                const markdown = `---\nname: ${name}\ndescription: Used in the Bot template journey\n---\n${instruction}\n`;
                return SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.create'].parse(await reviewed(author, 'skills.create', {
                    name, where: { kind: 'replace', rules: [] },
                    files: [{ path: 'SKILL.md', contentKind: 'utf8', contentBase64: Buffer.from(markdown).toString('base64') }],
                }));
            }
            await saveSkill('unused-recreate-skill', 'This Skill stays in the source library.');
            const chosen = await saveSkill('saved-recreate-skill', marker);
            expect(await reviewed(author, 'session.capabilities.set', {
                sessionId: sourceSessionRef.sessionId, kind: 'skill', id: chosen.skillId, state: 'on',
            })).toMatchObject({ ok: true, state: 'on' });
            const recreated = BotTemplateDraftResultV1Schema.parse(await reviewed(author, BOT_TEMPLATE_DRAFT_ACTION_ID_V1, {
                sourceSessionRef, content: { ...content, firstTask: "Read the saved Skill before reporting." },
            }));
            expect(recreated.summary.includes.skills).toBe(1);

            const reopened = await reopenBotDraft(author, recreated.draftArtifactId);
            expect(reopened.draft.candidates.skills.map(({ title, sourceSkillId }) => ({ title, sourceSkillId })))
                .toEqual([{ title: 'saved-recreate-skill', sourceSkillId: chosen.skillId }]);
            const released = BotTemplateReleaseResultV1Schema.parse(await reviewed(author, 'template.release', {
                draftArtifactId: recreated.draftArtifactId, expectedRevision: reopened.revision, version: '1.0.0', changelog: '',
            }));
            const source = { kind: 'artifact' as const, serverId: fixture.serverId, artifactId: released.artifactId };
            const preview = BotTemplatePreviewResultV1Schema.parse(await reviewed(author, 'template.preview', { source }));
            expect(preview.release.content.startsAs.skills.map(skill => skill.title)).toEqual(['saved-recreate-skill']);
            expect(JSON.stringify(preview.release)).not.toContain(chosen.skillId);
            const after = Date.now();
            const birth = await startReleasedBot(author, { draft: recreated, released, source });
            expect(birth.sessionId).not.toBe(sourceSessionRef.sessionId);
            const skillRoots = (argv: readonly string[]) => argv.flatMap((arg, index) => {
                const root = argv[index + 1];
                return arg === '--plugin-dir' && root ? [root] : [];
            });
            const selectedFile = (root: string) => join(root, 'skills', 'saved-recreate-skill', 'SKILL.md');
            const invocation = await waitForFakeClaudeInvocation(nativeLog, event =>
                typeof event.ts === 'number' && event.ts >= after && skillRoots(event.argv).some(root => existsSync(selectedFile(root))));
            const roots = skillRoots(invocation.argv);
            const selectedRoot = roots.find(root => existsSync(selectedFile(root)));
            if (!selectedRoot) throw new Error('The started Agent has no selected Skill directory');
            expect(await readFile(selectedFile(selectedRoot), 'utf8')).toContain(marker);
            expect(roots.some(root => existsSync(join(root, 'skills', 'unused-recreate-skill', 'SKILL.md')))).toBe(false);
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
            const roleId = instance.installedRole.id;
            const readRole = async () => RoleActionOutputSchemasV1['roles.get'].parse(await reviewed(reader, 'roles.get', { roleId }));
            const installed = await readRole();
            expect(current.startsAs.role).toMatchObject({ id: roleId, revision: installed.revision });
            const mine = 'Check the recipient evidence before reporting.';
            await reviewed(reader, 'roles.update', {
                roleId, expectedRevision: installed.revision,
                role: { ...installed.role, instructions: roleInstructionsFromTextV1(mine) },
            });

            const nextTask = 'Check the release evidence and flag changes since the last review.';
            const theirs = 'Read the release evidence and summarize changes before reporting.';
            const edited = BotTemplateDraftResultV1Schema.parse(await reviewed(author, BOT_TEMPLATE_DRAFT_ACTION_ID_V1, {
                sourceSessionRef: offer.draft.sourceSessionRef, draftArtifactId: offer.draft.draftArtifactId,
                expectedRevision: offer.draft.revision,
                content: {
                    ...content,
                    startsAs: { ...content.startsAs, role: { ...content.startsAs.role, instructions: roleInstructionsFromTextV1(theirs) } },
                    firstTask: nextTask,
                },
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

            const roleReview = review.startsAs.role;
            const conflict = roleReview.comparison.segments.find(segment => segment.kind === 'conflict');
            if (!conflict) throw new Error('Review did not show the conflicting recipient and author edits');
            expect(conflict).toMatchObject({ base: readRoleInlineInstructionsV1(content.startsAs.role.instructions), mine, theirs });
            const applied = BotTemplateUpdateApplyResultV1Schema.parse(await reviewed(reader, 'template.updates.apply', {
                sessionRef, expectedVersion: review.upstream.release.version, expectedRevision: review.upstream.revision,
                startsAs: { role: { expectedRevision: roleReview.revision, choices: { [String(conflict.index)]: 'mine' } } },
            }));
            expect(applied).toMatchObject({ acceptedVersion: updated.release.version, kept: ['role'] });
            expect(await readBotInstance(reader, birth.sessionId)).toMatchObject({
                acceptedVersion: updated.release.version,
                installedRole: instance.installedRole,
            });
            const kept = await readRole();
            expect(kept.revision).toEqual(roleReview.revision);
            expect(readRoleInlineInstructionsV1(kept.role.instructions)).toBe(mine);
        });

        it('delivers the released first-task choice to the native Bot onboarding turn', async () => {
            const firstTask = 'Prepare the release evidence for the next review.';
            const birth = await startReleasedBot(author, await releaseBotTemplate(firstTask));
            await waitForFakeClaudeUserText(nativeLog, prompt => prompt.includes('host-owned onboarding kickoff') && prompt.includes(firstTask));
            await waitFor(async () => (await fetchSessionV2(fixture.server.baseUrl, author.auth.token, birth.sessionId))
                .latestTurnStatus === 'completed', { context: 'the released Bot completes its native onboarding' });
        });

        it('copies portable template content as a new Team draft without creating a release (PC-TEAM U2)', async () => {
            const { sourceSessionRef } = original;
            fixture.takeRequestObservations();
            const drafted = await author.executeAsPerson(BOT_TEMPLATE_DRAFT_ACTION_ID_V1, {
                sourceSessionRef, owner: { kind: 'team', teamId }, content, copy: true,
            });
            if (!drafted.ok) throw new Error(`Team draft refused: ${drafted.errorCode}`);
            const copy = BotTemplateDraftResultV1Schema.parse(drafted.result);
            expect(copy.draftArtifactId).not.toBe(original.draftArtifactId);
            expect(copy).toMatchObject({ sourceSessionRef, summary: original.summary });
            const writes = fixture.takeRequestObservations().filter(({ method, path }) =>
                (method === 'POST' && path === '/v1/artifacts')
                || (['PUT', 'PATCH', 'DELETE'].includes(method) && path.startsWith('/v1/artifacts/')));
            expect(writes).toEqual([expect.objectContaining({ method: 'POST', path: '/v1/artifacts' })]);
            const opened = await reopenBotDraft(reader, copy.draftArtifactId, true);
            expect(opened).toMatchObject({
                draft: { state: 'draft', sourceSessionRef, content },
                revision: copy.revision,
                team: { canEdit: false, canDelete: false },
            });
            expect(await author.executeAsPerson('template.preview', { source: { kind: 'artifact', serverId: fixture.serverId,
                artifactId: copy.draftArtifactId } })).toMatchObject({ ok: false, errorCode: 'invalid_request' });
        });
    });
});
