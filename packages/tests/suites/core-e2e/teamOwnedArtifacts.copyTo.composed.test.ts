import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { BOT_TEMPLATE_DRAFT_ACTION_ID_V1 } from '@happier-dev/protocol/bots/templates/botTemplateActionIdsV1';
import { BotTemplateDraftResultV1Schema } from '@happier-dev/protocol/bots/templates/botTemplateActionSchemasV1';
import { PROFILE_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import { LaunchProfileV2Schema } from '@happier-dev/protocol/profiles/v2/schema';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createRunDirs } from '../../src/testkit/runDir';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';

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

    describe('release-bound Bot template', () => {
        let machine: Awaited<ReturnType<TeamSetupFFixture['enrollDaemon']>>;
        let original: ReturnType<typeof BotTemplateDraftResultV1Schema.parse>;
        const content = { v: 1, identity: { name: 'Release evidence Bot', description: '' },
            instructions: { markdown: 'Read the release evidence before reporting.' }, memoryRules: [], skills: [],
            needs: { software: [], connectedAccounts: [], mcpServers: [] } };

        async function startDraftSource() {
            const started = await author.executeAsPerson('session.spawn_new', { executionTarget: machine.target,
                directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' } });
            if (!started.ok) throw new Error(`Bot template source refused: ${started.errorCode}`);
            const birth = SessionSpawnNewActionResultV1Schema.parse(started.result);
            if (birth.type !== 'success') throw new Error(`Bot template source settled ${birth.type}`);
            return { serverId: fixture.serverId, sessionId: birth.sessionId };
        }

        beforeAll(async () => {
            machine = await fixture.enrollDaemon(author);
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
