import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import * as privacyKit from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { sealResourceRecipientKeyEnvelopesV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { prepareVerifiedOtherResourceRecipientEnvelopeV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { deleteDeploymentEnvironmentInTx } from '@/app/deployments/deploymentDispositionService';
import { listDeploymentDomainsInTx } from '@/app/deployments/deploymentDomainService';
import { readDeploymentEnvironmentInTx, readDeploymentReceiptInTx } from '@/app/deployments/deploymentReadService';
import { DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { renderPrismaCompatibleSqliteDatabaseUrl } from '@happier-dev/cli-common/firstPartyRuntime/server';
import { applySqliteMigrations } from '../../../../scripts/prismaMigrations';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1, encodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import {
    PROJECT_SOURCE_ROW_CHANGE_ENTITY_PREFIX_V1, PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1, PROJECT_SOURCES_READ_BATCH_PATH_V1,
    ProjectSourcesReadOutputV1Schema, ProjectSourcesReadBatchOutputV1Schema, ProjectSourcesUpdateOutputV1Schema, ProjectSourceV1Schema,
} from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { LEVELED_SESSION_SETTINGS_HTTP_PROJECTION_V1 } from '@happier-dev/protocol/teams';
import { ProjectSessionDefaultsV1Schema } from '@happier-dev/protocol/projects/projectSessionDefaultsV1';
import { z } from 'zod/mini';
import { PROJECT_SETUP_ARTIFACT_KIND_V1, PROJECT_SETUP_ARTIFACT_STORED_KIND_V1, ProjectSharedSetupV1Schema } from '@happier-dev/protocol/projects/projectSetupV1';
import { buildProjectSourceSetupUrlV1 } from '@happier-dev/protocol/projects/sources/projectSourceSetupLinkV1';
import { createDbMaintenanceClient, db } from '@/storage/db';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { inTx } from '@/storage/inTx';
import { eventRouter } from '@/app/events/eventRouter';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { io as connectSocket, type Socket as ClientSocket } from 'socket.io-client';
import { buildAccountChangeRowsSocketAuthV1, ChangeKindSchema, readPushedAccountChangesPageV1 } from '@happier-dev/protocol/changes';
import { auth } from '@/app/auth/auth';
import { startSocket } from '@/app/api/socket';
import {
    buildAccountStoredContentCompatibilitySocketAuthV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION_PROTOCOL_VERSION,
} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { changesRoutes } from '@/app/api/routes/changes/changesRoutes';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createProjectSourceInTx, readProjectSourceInTx, updateProjectSourceInTx, deleteProjectSourceInTx, listProjectSourcesInTx, resolveProjectSourceAudiencesInTx } from './projectSourceService';
import { projectSourceRoutes } from '@/app/api/routes/projects/projectSourceRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { readArtifactHeaderForCallerInTx } from '@/app/artifacts/artifactAccessService';

const repository = { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' }, repository: { nameWithOwner: 'acme/repo', cloneUrl: 'https://github.com/acme/repo.git', visibility: 'private' }, protocol: 'https' };
const serverId = 'home';
describe('Source catalog real SQLite owner', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-source-catalog-', initEncrypt: true, initAuth: true }); }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); });
    const account = () => db.account.create({ data: { encryptionMode: 'plain' } });

    it('admits a Source share to several Groups with one Group read and rejects an archived or wrong-Team pair', async () => {
        const owner = await account();
        const [team, otherTeam] = await Promise.all(['Share team', 'Other team'].map(name => db.team.create({ data: { name } })));
        await db.teamMembership.createMany({ data: [team, otherTeam].map(row => ({ teamId: row.id, accountId: owner.id, role: 'owner' as const })) });
        const groups = await Promise.all(Array.from({ length: 8 }, (_, index) => db.teamGroup.create({ data: {
            teamId: team.id, name: storedPlainPrivateLabel(`Group ${index}`),
        } })));
        const grant = (teamId: string, groupId: string) => ({ principal: { kind: 'group' as const, teamId, groupId }, level: 'view' as const });
        const share = (audience: ReturnType<typeof grant>[]) => inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: crypto.randomUUID(), name: 'Group share', audience,
        }));
        const audience = groups.map(group => grant(team.id, group.id));
        let reads = 0;
        const stop = observeSqliteRequests({ before: request => {
            if (request.model === 'TeamGroup' && ['findFirst', 'findMany'].includes(request.action)) reads++;
        } });
        try {
            expect(await share(audience)).toMatchObject({ ok: true, source: { audience } });
        } finally { stop(); }
        expect(await share([grant(otherTeam.id, groups[0]!.id)])).toMatchObject({ ok: false, error: 'source_access_denied' });
        await db.teamGroup.update({ where: { id: groups[0]!.id }, data: { archivedAt: new Date() } });
        expect(await share(audience)).toMatchObject({ ok: false, error: 'source_access_denied' });
        console.info('Source share Group reads', reads);
        expect(reads).toBe(1);
    });

    it('uses the admitted Team once when adding a Source audience Group in the same Team', async () => {
        const [owner, guest, otherGuest] = await Promise.all([account(), account(), account()]);
        const team = await db.team.create({ data: { name: 'Source audience', memberships: { create: [
            { accountId: owner.id, role: 'owner' }, { accountId: guest.id, role: 'guest' },
            { accountId: otherGuest.id, role: 'guest' },
        ] } } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Source readers') } });
        const guestMembership = await db.teamMembership.findFirstOrThrow({ where: { accountId: guest.id, teamId: team.id } });
        await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id,
            teamMembershipId: guestMembership.id, nativeContribution: true } });
        const created = await inTx(tx => createProjectSourceInTx(tx, owner.id, { serverId, requestKey: crypto.randomUUID(),
            name: 'Controlled Source', owner: { kind: 'team', teamId: team.id }, audience: [] }));
        if (!created.ok) throw new Error(created.error);
        const sourceId = created.source.id;
        const audience = [{ principal: { kind: 'group', teamId: team.id, groupId: group.id }, level: 'view' }];
        await withAuthenticatedTestApp(projectSourceRoutes, async app => {
            const url = `/v1/projects/sources/${sourceId}`;
            const open = (actorAccountId: string) => app.inject({ method: 'GET', url: `${url}?serverId=${serverId}`,
                headers: { 'x-test-user-id': actorAccountId } });
            expect((await open(guest.id)).statusCode).toBe(404);

            let teamReads = 0;
            const stop = observeSqliteRequests({ before: request => {
                if (request.model === 'Team' && request.action === 'findMany') teamReads++;
            } });
            try {
                const saved = await app.inject({ method: 'PATCH', url, headers: { 'x-test-user-id': owner.id },
                    payload: { serverId, sourceId, expectedRevision: created.source.revision, patch: { audience } } });
                expect(saved.statusCode, saved.body).toBe(200);
                expect(saved.json()).toMatchObject({ ok: true, source: { id: sourceId, audience } });
            } finally { stop(); }
            const allowed = await open(guest.id);
            expect(allowed.statusCode, allowed.body).toBe(200);
            expect(allowed.json()).toMatchObject({ ok: true, source: { id: sourceId }, canManage: false });
            expect((await open(otherGuest.id)).statusCode).toBe(404);
            console.info('PATCH Source audience Team reads', teamReads);
            expect(teamReads).toBe(1);
        });
    });

    it('admits a Team Source repository replacement once when no preview cleanup is configured', async () => {
        const owner = await account();
        const team = await db.team.create({ data: { name: 'Source repository', memberships: { create: { accountId: owner.id, role: 'owner' } } } });
        const created = await inTx(tx => createProjectSourceInTx(tx, owner.id, { serverId, requestKey: crypto.randomUUID(),
            name: 'Team repository', owner: { kind: 'team', teamId: team.id }, audience: [] }));
        if (!created.ok) throw new Error(created.error);
        const sourceId = created.source.id;
        const repository = {
            provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: 'owner/replacement', visibility: 'private' }, protocol: 'https',
        };
        await withAuthenticatedTestApp(app => {
            app.machineDaemonPresence = { in: () => ({ fetchSockets: async () => [] }) };
            projectSourceRoutes(app);
        }, async app => {
            let teamReads = 0;
            const stop = observeSqliteRequests({ before: request => {
                if (request.model === 'Team' && request.action === 'findMany') teamReads++;
            } });
            try {
                const saved = await app.inject({ method: 'PATCH', url: `/v1/projects/sources/${sourceId}`,
                    headers: { 'x-test-user-id': owner.id },
                    payload: { serverId, sourceId, expectedRevision: created.source.revision, patch: { repository } } });
                expect(saved.statusCode, saved.body).toBe(200);
                expect(saved.json()).toMatchObject({ ok: true, source: { id: sourceId, repository: { repository: repository.repository } } });
            } finally { stop(); }
            console.info('PATCH Source repository Team reads', teamReads);
            expect(teamReads).toBe(1);
        });
    });

    it('reads the exact Source batch once while preserving a private Source refusal and current names', async () => {
        const [owner, other] = await Promise.all([account(), account()]);
        const owned = await inTx(async tx => {
            const sources = [];
            for (let index = 0; index < 7; index++) {
                sources.push(await createProjectSourceInTx(tx, owner.id, {
                    serverId, requestKey: crypto.randomUUID(), name: `readable-${index}`,
                }));
            }
            return sources;
        });
        const privateResult = await inTx(tx => createProjectSourceInTx(tx, other.id, {
            serverId, requestKey: crypto.randomUUID(), name: 'other-account-private',
        }));
        if (!privateResult.ok || owned.some(result => !result.ok)) throw new Error('Expected admitted Source fixtures');
        const visible = owned.flatMap(result => result.ok ? [result.source] : []);
        const hidden = privateResult.source.id;
        await withAuthenticatedTestApp(projectSourceRoutes, async app => {
            async function measure<T>(read: () => Promise<T>) {
                let selectedReads = 0;
                const stop = observeSqliteRequests({ before: request => {
                    if (['ProjectSource', 'ProjectSourceSessionDefaults'].includes(request.model ?? '')
                        && request.action.startsWith('find')) selectedReads++;
                } });
                try {
                    const body = await read();
                    return { selectedReads, body };
                } finally { stop(); }
            }
            function read(actor: string, ids: string[]) {
                return measure(async () => {
                    const response = await app.inject({ method: 'POST', url: '/v1/projects/sources/read',
                        headers: { 'x-test-user-id': actor }, payload: { sourceIds: ids } });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json();
                });
            }
            const smallIds = [hidden, visible[0]!.id];
            const wideIds = [hidden, ...visible.map(row => row.id)];
            async function readIndividually(ids: string[]) {
                return measure(async () => {
                    for (const id of ids) {
                        const response = await app.inject({ method: 'GET', url: `/v1/projects/sources/${id}?serverId=${serverId}`,
                            headers: { 'x-test-user-id': owner.id } });
                        expect(response.statusCode, response.body).toBe(id === hidden ? 404 : 200);
                    }
                });
            }
            const singleSmall = await readIndividually(smallIds);
            const singleWide = await readIndividually(wideIds);
            console.info('Project Source individual reads', { small: singleSmall.selectedReads, wide: singleWide.selectedReads });
            const small = await read(owner.id, smallIds);
            const wide = await read(owner.id, wideIds);
            expect(small.body.results).toMatchObject([
                { sourceId: hidden, result: { ok: false, error: 'source_unavailable' } },
                { sourceId: visible[0]!.id, result: { ok: true, source: { id: visible[0]!.id, name: 'readable-0' } } },
            ]);
            expect(wide.body.results).toMatchObject([
                small.body.results[0], ...visible.map(row => ({ sourceId: row.id, result: { ok: true, source: { id: row.id, name: row.name } } })),
            ]);
            expect(small.selectedReads).toBeGreaterThan(0);
            expect(wide.selectedReads).toBe(small.selectedReads);
            console.info('Project Source batch reads', { small: small.selectedReads, wide: wide.selectedReads });
            await db.projectSource.update({ where: { id: visible[0]!.id }, data: { name: 'renamed', revision: { increment: 1 } } });
            expect((await read(owner.id, [visible[0]!.id])).body.results).toMatchObject([
                { result: { ok: true, source: { name: 'renamed', revision: 2 } } },
            ]);
            expect((await read(other.id, [hidden, visible[0]!.id])).body.results).toMatchObject([
                { result: { ok: true, source: { name: 'other-account-private' } } },
                { result: { ok: false, error: 'source_unavailable' } },
            ]);
        });
    });

    it('stores repository-free SQLite Sources with their final child relations and creator lifetime', async () => {
        const migrationsDir = fileURLToPath(new URL('../../../../prisma/sqlite/migrations/', import.meta.url));
        const directory = await mkdtemp(join(tmpdir(), 'happier-source-final-schema-'));
        const databasePath = join(directory, 'source.sqlite');
        const client = await createDbMaintenanceClient('sqlite', renderPrismaCompatibleSqliteDatabaseUrl({ dbPath: databasePath, platform: process.platform }));
        try {
            await applySqliteMigrations({ databasePath, migrationsDir });
            const creator = await client.account.create({ data: { encryptionMode: 'plain' } });
            const team = await client.team.create({ data: { name: 'Source owner' } });
            const owner = { kind: 'team', teamId: team.id };
            const source = await client.projectSource.create({ data: {
                createdByAccountId: creator.id, name: 'Repository-free Source', owner, audience: [], attachments: [],
            } });
            const machine = await client.machine.create({ data: {
                id: crypto.randomUUID(), accountId: creator.id, metadata: '{}',
            } });
            const artifact = await client.artifact.create({ data: {
                id: crypto.randomUUID(), accountId: creator.id, header: new Uint8Array([1]),
                body: new Uint8Array([2]), dataEncryptionKey: new Uint8Array([3]),
            } });
            const environment = await client.deploymentEnvironment.create({ data: {
                projectSourceId: source.id, createdByAccountId: creator.id, protection: 'nonProduction',
                purpose: 'standard', deployerMode: 'managers', controllerMachineId: machine.id,
                contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
            } });
            const defaults = await client.projectDeploymentDefaults.create({ data: { projectSourceId: source.id } });
            expect(source).toMatchObject({ repository: null, owner, deletedAt: null, revision: 1 });
            const raw = await client.$queryRaw<Array<{ absent: number | bigint }>>`
                SELECT COUNT(*) AS absent FROM "ProjectSource" WHERE "id" = ${source.id} AND "repository" IS NULL
            `;
            expect(Number(raw[0]?.absent)).toBe(1);
            await expect(client.projectSource.delete({ where: { id: source.id } })).rejects.toMatchObject({ code: 'P2003' });
            expect(await client.deploymentEnvironment.findMany()).toEqual([environment]);
            expect(await client.projectDeploymentDefaults.findMany()).toEqual([defaults]);
            expect(await client.$queryRawUnsafe('PRAGMA index_info("ProjectSource_createdByAccountId_id_idx")'))
                .toMatchObject([{ name: 'createdByAccountId' }, { name: 'id' }]);
            expect(await client.$queryRawUnsafe('PRAGMA foreign_key_check')).toEqual([]);

            const creatorWithoutChildren = await client.account.create({ data: { encryptionMode: 'plain' } });
            const teamSource = await client.projectSource.create({ data: {
                createdByAccountId: creatorWithoutChildren.id, name: 'Team-owned Source', owner, audience: [], attachments: [],
            } });
            await client.account.delete({ where: { id: creatorWithoutChildren.id } });
            expect(await client.projectSource.findUnique({ where: { id: teamSource.id } }))
                .toMatchObject({ createdByAccountId: null, owner });
        } finally {
            await client.$disconnect();
            await rm(directory, { recursive: true, force: true });
        }
    });
    it('keeps one admitted owner independent of plural audience and protects owner changes with current authority and CAS', async () => {
        const [creator, administrator, outsider] = await Promise.all([account(), account(), account()]);
        const teams = await Promise.all(['Owner team', 'Audience team'].map(name => db.team.create({ data: { name } })));
        for (const team of teams) await db.teamMembership.create({ data: { teamId: team.id, accountId: creator.id, role: 'owner' } });
        await db.teamMembership.create({ data: { teamId: teams[0].id, accountId: administrator.id, role: 'admin' } });
        const audience = teams.map(team => ({ principal: { kind: 'team', teamId: team.id }, level: 'view' }));
        const input = { serverId, requestKey: crypto.randomUUID(), name: 'Owned source', repository, audience };
        const personal = await inTx(tx => createProjectSourceInTx(tx, creator.id, input));
        expect(personal).toMatchObject({ ok: true, source: { owner: { kind: 'account', accountId: creator.id },
            audienceTeams: teams.map(({ id, name }) => ({ teamId: id, name })) } });
        if (!personal.ok) throw new Error(personal.error);
        expect(await inTx(tx => createProjectSourceInTx(tx, creator.id, { ...input,
            owner: { kind: 'account', accountId: creator.id } }))).toEqual(personal);
        const teamOwner = { kind: 'team', teamId: teams[0].id };
        expect(await inTx(tx => updateProjectSourceInTx(tx, administrator.id, { serverId, sourceId: personal.source.id,
            expectedRevision: personal.source.revision, patch: { owner: teamOwner } }))).toEqual({ ok: false, error: 'source_access_denied' });
        expect(await inTx(tx => createProjectSourceInTx(tx, outsider.id, { ...input, requestKey: crypto.randomUUID(),
            audience: [], owner: teamOwner }))).toEqual({ ok: false, error: 'source_access_denied' });
        expect(await inTx(tx => createProjectSourceInTx(tx, creator.id, { ...input, owner: teamOwner })))
            .toEqual({ ok: false, error: 'source_conflict' });
        const owned = await inTx(tx => createProjectSourceInTx(tx, creator.id, { ...input,
            requestKey: crypto.randomUUID(), audience: [], owner: teamOwner }));
        expect(owned).toMatchObject({ ok: true, source: { owner: teamOwner } });
        if (!owned.ok) throw new Error(owned.error);
        expect(await inTx(tx => readProjectSourceInTx(tx, administrator.id, { serverId, sourceId: owned.source.id })))
            .toMatchObject({ ok: true, canManage: true });
        const moved = await inTx(tx => updateProjectSourceInTx(tx, creator.id, { serverId, sourceId: personal.source.id,
            expectedRevision: personal.source.revision, patch: { owner: teamOwner, audience: [] } }));
        expect(moved).toMatchObject({ ok: true, source: { owner: teamOwner, createdByAccountId: creator.id, audience: [],
            audienceTeams: [{ teamId: teams[0].id, name: teams[0].name }] } });
        if (!moved.ok) throw new Error(moved.error);
        expect(await inTx(tx => readProjectSourceInTx(tx, administrator.id, { serverId, sourceId: personal.source.id })))
            .toMatchObject({ ok: true, canManage: true, source: { owner: teamOwner } });
        expect(await inTx(tx => readProjectSourceInTx(tx, creator.id, { serverId, sourceId: personal.source.id })))
            .toEqual(moved);
        expect(await inTx(tx => listProjectSourcesInTx(tx, administrator.id, { serverId, query: 'Owned source' })))
            .toMatchObject({ ok: true, sources: expect.arrayContaining([expect.objectContaining({ id: personal.source.id })]) });
        const mutations: string[] = [];
        const stop = observeSqliteRequests({ before: request => {
            if (request.model === 'ProjectSource' && ['create', 'update', 'updateMany', 'delete', 'deleteMany'].includes(request.action)) mutations.push(request.action);
        } });
        try {
            expect(await inTx(tx => updateProjectSourceInTx(tx, creator.id, { serverId, sourceId: personal.source.id,
                expectedRevision: moved.source.revision, patch: { owner: teamOwner } }))).toEqual(moved);
            expect(mutations).toEqual([]);
        } finally { stop(); }
        expect(await inTx(tx => updateProjectSourceInTx(tx, creator.id, { serverId, sourceId: personal.source.id,
            expectedRevision: personal.source.revision, patch: { owner: { kind: 'account', accountId: creator.id } } })))
            .toMatchObject({ ok: false, error: 'source_conflict' });
        await db.teamMembership.updateMany({ where: { teamId: teams[0].id, accountId: creator.id }, data: { status: 'suspended' } });
        expect(await inTx(tx => updateProjectSourceInTx(tx, creator.id, { serverId, sourceId: personal.source.id,
            expectedRevision: moved.source.revision, patch: { owner: { kind: 'account', accountId: creator.id } } })))
            .toEqual({ ok: false, error: 'source_unavailable' });
        expect(await inTx(tx => updateProjectSourceInTx(tx, administrator.id, { serverId, sourceId: personal.source.id,
            expectedRevision: moved.source.revision, patch: { owner: { kind: 'team', teamId: teams[0].id, accountId: creator.id } } })))
            .toEqual({ ok: false, error: 'source_invalid' });
    });
    it('persists repository-free Sources with one explicit owner, canonical replay and repository attachment under CAS', async () => {
        const owner = await account();
        const input = { serverId, requestKey: crypto.randomUUID(), name: 'Stored application' };
        const created = await inTx(tx => createProjectSourceInTx(tx, owner.id, input));
        expect(created).toMatchObject({ ok: true, source: { owner: { kind: 'account', accountId: owner.id } } });
        if (!created.ok) throw new Error(created.error);
        expect(created.source).not.toHaveProperty('repository');
        expect((await db.projectSource.findUniqueOrThrow({ where: { id: created.source.id } })).repository).toBeNull();
        expect(await inTx(tx => listProjectSourcesInTx(tx, owner.id, { serverId, query: 'Stored application' })))
            .toMatchObject({ ok: true, sources: [{ id: created.source.id }] });
        expect(await inTx(tx => readProjectSourceInTx(tx, owner.id, { serverId, sourceId: created.source.id }))).toEqual(created);
        expect(await inTx(tx => createProjectSourceInTx(tx, owner.id, input))).toEqual(created);
        // Creation publishes the Source's catalog row address; a repository attach republishes the catalog id.
        const beforeReplay = await db.accountChange.findFirstOrThrow({ where: {
            accountId: owner.id, entityId: { startsWith: PROJECT_SOURCE_ROW_CHANGE_ENTITY_PREFIX_V1 },
        } });
        const attached = await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: created.source.id,
            expectedRevision: created.source.revision, patch: { repository } }));
        expect(attached).toMatchObject({ ok: true, source: { repository, owner: { kind: 'account', accountId: owner.id } } });
        if (!attached.ok) throw new Error(attached.error);
        expect(await inTx(tx => createProjectSourceInTx(tx, owner.id, input))).toEqual(attached);
        const afterChange = await db.accountChange.findFirstOrThrow({ where: {
            accountId: owner.id, entityId: PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1,
        } });
        expect(afterChange.cursor).toBeGreaterThan(beforeReplay.cursor);
        expect(await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: created.source.id,
            expectedRevision: attached.source.revision, patch: { repository } }))).toEqual(attached);
        expect((await db.accountChange.findFirstOrThrow({ where: {
            accountId: owner.id, entityId: PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1,
        } })).cursor).toBe(afterChange.cursor);
        expect(await inTx(tx => listProjectSourcesInTx(tx, owner.id, { serverId, query: 'Stored application' })))
            .toMatchObject({ ok: true, sources: [{ id: created.source.id }] });
        const cleared = await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: created.source.id,
            expectedRevision: attached.source.revision, patch: { repository: null } }));
        expect(cleared).toMatchObject({ ok: true, source: { revision: attached.source.revision + 1 } });
        if (!cleared.ok) throw new Error(cleared.error);
        expect(cleared.source).not.toHaveProperty('repository');
        expect((await db.projectSource.findUniqueOrThrow({ where: { id: created.source.id } })).repository).toBeNull();
        expect(await inTx(tx => readProjectSourceInTx(tx, owner.id, { serverId, sourceId: created.source.id }))).toEqual(cleared);
        expect(await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: created.source.id,
            expectedRevision: cleared.source.revision, patch: { repository: null } }))).toEqual(cleared);
        expect(await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: created.source.id,
            expectedRevision: attached.source.revision, patch: { repository } })))
            .toMatchObject({ ok: false, error: 'source_conflict' });
    });
    it.each(['member', 'admin', 'owner'] as const)('authorizes own Source Team sharing for a %s through HTTP independently of direct Account sharing', async role => {
        const [owner, recipient] = await Promise.all([account(), account()]);
        const team = await db.team.create({ data: { name: `Source sharing ${role}` } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: 'member' } });
        const row = await source(owner.id);
        await withAuthenticatedTestApp(projectSourceRoutes, async app => {
            const headers = { 'x-test-user-id': owner.id };
            const teamAudience = [{ principal: { kind: 'team', teamId: team.id }, level: 'view' }];
            const shared = await app.inject({ method: 'PATCH', url: `/v1/projects/sources/${row.id}`, headers,
                payload: { serverId, sourceId: row.id, expectedRevision: row.revision, patch: { audience: teamAudience } } });
            if (role === 'member') {
                expect(shared.statusCode, shared.body).toBe(403);
                expect(shared.json()).toEqual({ ok: false, error: 'source_access_denied' });
                expect((await db.projectSource.findUniqueOrThrow({ where: { id: row.id } })).audience).toEqual([]);
            } else {
                expect(shared.statusCode, shared.body).toBe(200);
                expect(shared.json()).toMatchObject({ ok: true, source: { audience: teamAudience } });
                const read = await app.inject({ method: 'GET', url: `/v1/projects/sources/${row.id}?serverId=home`,
                    headers: { 'x-test-user-id': recipient.id } });
                expect(read.statusCode, read.body).toBe(200);
            }
            const current = await db.projectSource.findUniqueOrThrow({ where: { id: row.id } });
            const direct = await app.inject({ method: 'PATCH', url: `/v1/projects/sources/${row.id}`, headers,
                payload: { serverId, sourceId: row.id, expectedRevision: current.revision,
                    patch: { audience: [{ principal: { kind: 'account', accountId: recipient.id }, level: 'view' }] } } });
            expect(direct.statusCode, direct.body).toBe(200);
            const read = await app.inject({ method: 'GET', url: `/v1/projects/sources/${row.id}?serverId=home`,
                headers: { 'x-test-user-id': recipient.id } });
            expect(read.statusCode, read.body).toBe(200);
        });
    });
    it('serves acknowledged mutations and current conflicts through authenticated HTTP, with exact path/body identity', async () => {
        const owner = await account();
        await withAuthenticatedTestApp(projectSourceRoutes, async app => {
            const headers = { 'x-test-user-id': owner.id };
            const createInput = { serverId, requestKey: crypto.randomUUID(), name: 'HTTP source', repository };
            const created = await app.inject({ method: 'POST', url: '/v1/projects/sources', headers, payload: createInput });
            expect(created.statusCode, created.body).toBe(200);
            const row = created.json().source;
            const payload = { serverId, sourceId: row.id, expectedRevision: row.revision, patch: { name: 'HTTP update' } };
            const updated = await app.inject({ method: 'PATCH', url: `/v1/projects/sources/${row.id}`, headers, payload });
            expect(updated.statusCode, updated.body).toBe(200);
            expect(updated.json()).toMatchObject({ ok: true, canManage: true, source: { name: 'HTTP update' } });
            const replayed = await app.inject({ method: 'POST', url: '/v1/projects/sources', headers, payload: createInput });
            expect(replayed.json()).toEqual(updated.json());
            const changedIntent = await app.inject({ method: 'POST', url: '/v1/projects/sources', headers, payload: { ...createInput, name: 'Changed create' } });
            expect(changedIntent.statusCode).toBe(409);
            expect(changedIntent.json()).toEqual({ ok: false, error: 'source_conflict' });
            const conflict = await app.inject({ method: 'PATCH', url: `/v1/projects/sources/${row.id}`, headers, payload });
            expect(conflict.statusCode, conflict.body).toBe(409);
            expect(conflict.json()).toMatchObject({ ok: false, error: 'source_conflict', current: { name: 'HTTP update' } });
            expect((await app.inject({ method: 'PATCH', url: `/v1/projects/sources/another-source`, headers, payload })).statusCode).toBe(400);
            const invalid = await app.inject({ method: 'POST', url: '/v1/projects/sources', headers, payload: { serverId, requestKey: crypto.randomUUID(), name: 'Invalid', repository, token: 'must-not-persist' } });
            expect(invalid.statusCode).toBe(400);
            expect(invalid.json()).toEqual({ ok: false, error: 'source_invalid' });
            const listed = await app.inject({ method: 'GET', url: '/v1/projects/sources?serverId=home&query=HTTP', headers });
            expect(listed.json()).toMatchObject({ ok: true, sources: [{ id: row.id }], coverage: { complete: true, nextCursor: null } });
            const apiHeaders = { ...headers, 'x-test-auth-token-kind': 'api_token', 'x-test-api-token-account-id': owner.id,
                'x-test-api-token-principal-id': 'full-principal', 'x-test-api-token-credential-id': 'full-credential' };
            expect((await app.inject({ method: 'GET', url: `/v1/projects/sources/${row.id}?serverId=home`, headers: apiHeaders })).statusCode).toBe(200);
        });
    });
    async function source(ownerId: string, audience: unknown[] = []) {
        const result = await inTx(tx => createProjectSourceInTx(tx, ownerId, { serverId, requestKey: crypto.randomUUID(), name: 'Repo', repository, audience }));
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.error);
        return result.source;
    }
    it.each([
        'encrypted members', 'a plain member and a fully cleaned removed Environment', 'a plain member and a retired link',
        'a plain member and an earlier release', 'a plain member and a removed Environment with keep running',
    ] as const)(
        'moves a serving App to its Team with %s', async scenario => {
            const clean = scenario === 'a plain member and a fully cleaned removed Environment';
            const keepRunning = scenario === 'a plain member and a removed Environment with keep running';
            const owner = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
            const { accountId: memberId } = await createRotatedE2eeAccount();
            const waiting = scenario === 'encrypted members' ? await db.account.create({
                data: { encryptionMode: 'e2ee', publicKey: createSignedAccountContentBinding().publicKey, name: 'Waiting Member' },
            }) : null;
            const plain = await account();
            const team = await db.team.create({ data: { name: 'Deployment Team', memberships: { create: [
                { accountId: owner.id, role: 'owner' }, { accountId: memberId, role: clean || keepRunning ? 'admin' : 'member' },
                ...(waiting ? [{ accountId: waiting.id, role: 'member' as const }] : []),
                { accountId: plain.id, role: 'member', status: scenario === 'encrypted members' ? 'suspended' : 'active' },
            ] } } });
            const project = await source(owner.id);
            const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
                metadata: '{}', installationId: crypto.randomUUID(), installationMlDsa65PublicKey: Uint8Array.from(installationKeyPairFixture().publicKey) } });
            await db.machineGrant.create({ data: { machineId: machine.id, principalKind: 'team',
                teamId: team.id, accessLevel: 'admin', createdByAccountId: owner.id } });
            const current = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [memberId]))).get(memberId);
            if (!current) throw new Error('Missing current recipient binding');
            const kem = await loadXWingDraft11();
            const withheld = new Map<string, () => Promise<void>>();
            async function document(kind: string, shared: boolean) {
                const dataKey = tweetnacl.randomBytes(32);
                const wrap = prepareVerifiedOtherResourceRecipientEnvelopeV1({
                    recipient: current!.recipient, dataKey, purpose: 'artifact', kem, randomBytes: tweetnacl.randomBytes,
                });
                const artifact = await db.artifact.create({ data: {
                    id: crypto.randomUUID(), accountId: owner.id, kind, headerVersion: 1, bodyVersion: 1,
                    header: new Uint8Array([1]), body: new Uint8Array([2]),
                    dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact',
                        suite: 'legacy', dataKey, recipientPublicKey: owner.contentPublicKey!, randomBytes: tweetnacl.randomBytes })),
                } });
                const share = async () => {
                    await db.artifactGrant.create({ data: { artifactId: artifact.id, principalKind: 'team', teamId: team.id,
                        accessLevel: 'admin', createdByAccountId: owner.id } });
                    await db.artifactKeyEnvelope.create({ data: { ...wrap, artifactId: artifact.id,
                        encryptedDataKey: privacyKit.decodeBase64(wrap.encryptedDataKey) } });
                }
                if (shared) await share();
                else withheld.set(artifact.id, share);
                return { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
            }
            const createEnvironment = async (shared: boolean) => db.deploymentEnvironment.create({ data: {
                projectSourceId: project.id, createdByAccountId: owner.id, controllerMachineId: machine.id,
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'members', referencedSavedSecretRevisions: [],
                ...await document(DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, shared),
            } });
            const production = await createEnvironment(true);
            const link = await db.deploymentTargetLink.create({ data: {
                environmentId: production.id, createdByAccountId: owner.id, role: 'runtime', sourceKind: 'host',
                hostTargetId: 'own-server', targetKind: 'ownServer', state: 'configured',
                machineId: machine.id, installationId: machine.installationId,
                ...await document(DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, true),
            } });
            const receipt = async (shared: boolean, state: 'running_unverified' | 'succeeded' = 'running_unverified') => db.deployment.create({ data: {
                environmentId: production.id, targetLinkId: link.id, operation: 'deploy', state,
                requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(), requestedByAccountId: owner.id,
                settledAt: new Date(), ...await document(DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, shared),
            } });
            await db.deploymentEnvironment.update({ where: { id: production.id }, data: { runtimeTargetLinkId: link.id } });
            const deploymentHomeId = await getOrCreateServerIdentityId();
            const readEnvironment = (environmentId: string, forMove = false, actorAccountId = owner.id) => inTx(tx => readDeploymentEnvironmentInTx(tx, actorAccountId, {
                serverId: deploymentHomeId, environmentId,
                ...(forMove ? { includeRetainedTargetLinkCleanup: true } : {}),
            }));
            let ordinaryRead: ((actorAccountId?: string) => Promise<unknown>) | undefined;
            let missingArtifactId: string | null = null;
            let staleReceiptArtifactId: string | null = null;
            if (scenario === 'a plain member and a retired link') {
                const retired = await db.deploymentTargetLink.create({ data: {
                    environmentId: production.id, createdByAccountId: owner.id, role: 'runtime', sourceKind: 'host',
                    hostTargetId: 'old-server', targetKind: 'ownServer', state: 'configured', deletedAt: new Date(),
                    ...await document(DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, false),
                } });
                expect(await readEnvironment(production.id, true)).toMatchObject({
                    ok: true, retainedTargetLinkCleanupCompleteIds: expect.arrayContaining([retired.id]),
                });
                const preview = await db.deploymentEnvironment.create({ data: {
                    projectSourceId: project.id, createdByAccountId: owner.id, controllerMachineId: machine.id,
                    protection: 'nonProduction', purpose: 'preview', deployerMode: 'members', referencedSavedSecretRevisions: [],
                    previewTemplateEnvironmentId: production.id, previewTargetLinkId: retired.id,
                    previewRepositoryId: project.id, previewPullRequestId: '42',
                    ...await document(DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, true),
                } });
                missingArtifactId = retired.contentArtifactId;
                ordinaryRead = async () => {
                    expect(await readEnvironment(preview.id)).toMatchObject({
                        ok: true, environment: { previewTemplateEnvironmentId: production.id, previewTargetLinkId: retired.id },
                    });
                    return readEnvironment(production.id);
                };
            }
            if (scenario === 'a plain member and an earlier release') {
                const earlier = await receipt(false, 'succeeded');
                missingArtifactId = earlier.contentArtifactId;
                staleReceiptArtifactId = earlier.contentArtifactId;
                ordinaryRead = (actorAccountId = owner.id) => inTx(tx => readDeploymentReceiptInTx(tx, actorAccountId, {
                    serverId: deploymentHomeId, environmentId: production.id, deploymentId: earlier.id,
                }));
            }
            if (clean || keepRunning) {
                const removed = await createEnvironment(keepRunning);
                const removedLink = await db.deploymentTargetLink.create({ data: {
                    environmentId: removed.id, createdByAccountId: owner.id, role: 'runtime', sourceKind: 'host',
                    hostTargetId: 'own-server', targetKind: 'ownServer', state: keepRunning ? 'deployed' : 'configured',
                    machineId: machine.id, installationId: machine.installationId,
                    ...await document(DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, true),
                } });
                await db.deploymentEnvironment.update({ where: { id: removed.id }, data: { runtimeTargetLinkId: removedLink.id } });
                const history = await db.deployment.create({ data: {
                    environmentId: removed.id, targetLinkId: removedLink.id, operation: 'deploy',
                    state: keepRunning ? 'running_unverified' : 'skipped', settledAt: new Date(),
                    requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(), requestedByAccountId: owner.id,
                    ...await document(DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, true),
                } });
                const createDomain = async (deleted: boolean) => db.deploymentDomain.create({ data: {
                    environmentId: removed.id, targetLinkId: removedLink.id, createdByAccountId: owner.id, state: 'active',
                    ...(deleted ? { deletedAt: new Date() } : {}),
                    ...await document(DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, false),
                } });
                const domain = keepRunning ? await createDomain(false) : null;
                if (keepRunning) {
                    await createDomain(true);
                    await db.deploymentTargetLink.update({ where: { id: removedLink.id }, data: { activeDeploymentId: history.id } });
                }
                expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, owner.id, {
                    serverId: deploymentHomeId, environmentId: removed.id, expectedRevision: removed.revision,
                    requestKey: crypto.randomUUID(), detachKeepRunning: keepRunning,
                }))).toMatchObject({ ok: true, detached: keepRunning });
                expect(await readEnvironment(removed.id, true)).toMatchObject({
                    ok: true, retainedTargetLinkCleanupCompleteIds: clean ? [removedLink.id] : [],
                });

                missingArtifactId = domain ? domain.contentArtifactId : removed.contentArtifactId;
                staleReceiptArtifactId = history.contentArtifactId;
                ordinaryRead = async (actorAccountId = owner.id) => {
                    expect(await readEnvironment(removed.id, false, actorAccountId)).toMatchObject({
                        ok: true, environment: { id: removed.id, deletedAtMs: expect.any(Number) },
                        targetLinks: [expect.objectContaining({ id: removedLink.id })],
                    });
                    expect(await inTx(tx => readDeploymentReceiptInTx(tx, actorAccountId, {
                        serverId: deploymentHomeId, environmentId: removed.id, deploymentId: history.id,
                    }))).toMatchObject({ ok: true, deployment: { id: history.id, contentArtifactId: history.contentArtifactId } });
                    if (domain) {
                        expect(await inTx(tx => listDeploymentDomainsInTx(tx, actorAccountId, {
                            serverId: deploymentHomeId, environmentId: removed.id,
                        }))).toMatchObject({ ok: true, domains: [{ id: domain.id, contentArtifactId: domain.contentArtifactId }] });
                        const { contentArtifactId } = domain;
                        if (!contentArtifactId) throw new Error('Expected the seeded Domain artifact');
                        expect(await inTx(tx => readArtifactHeaderForCallerInTx(tx, {
                            actorAccountId, artifactId: contentArtifactId,
                        }))).toMatchObject({ ok: true });
                    }
                    return { ok: true };
                };
            }
            if (ordinaryRead) expect(await ordinaryRead()).toMatchObject({ ok: true });
            const serving = await receipt(true);
            await db.deploymentTargetLink.update({ where: { id: link.id }, data: { activeDeploymentId: serving.id } });
            await withAuthenticatedTestApp(projectSourceRoutes, async app => {
                const move = () => app.inject({ method: 'PATCH', url: `/v1/projects/sources/${project.id}`,
                    headers: { 'x-test-user-id': owner.id }, payload: { serverId, sourceId: project.id,
                        expectedRevision: project.revision, patch: { owner: { kind: 'team', teamId: team.id } } } });
                if (waiting) {
                    const envelope = await db.artifactKeyEnvelope.findFirstOrThrow({ where: {
                        artifactId: serving.contentArtifactId!, recipientAccountId: memberId,
                    } });
                    await db.artifactKeyEnvelope.deleteMany({ where: { artifactId: envelope.artifactId, recipientAccountId: memberId } });
                    const refused = await move();
                    expect(refused.statusCode, refused.body).toBe(409);
                    expect(refused.json()).toMatchObject({ ok: false, error: 'source_move_documents_unavailable',
                        current: { id: project.id, revision: project.revision, owner: { kind: 'account', accountId: owner.id } },
                        details: { documentRecipientsAwaitingSignIn: [{ accountId: waiting.id, displayName: waiting.name }] } });
                    await db.artifactKeyEnvelope.create({ data: envelope });
                }
                if (scenario !== 'encrypted members') {
                    const grant = await db.artifactGrant.findFirstOrThrow({ where: { artifactId: serving.contentArtifactId! } });
                    await db.artifactGrant.delete({ where: { id: grant.id } });
                    const refused = await move();
                    expect(refused.statusCode, refused.body).toBe(409);
                    expect(refused.json()).toMatchObject({ ok: false, error: 'source_move_documents_unavailable',
                        current: { id: project.id, revision: project.revision } });
                    await db.artifactGrant.create({ data: grant });
                }
                if (missingArtifactId && ordinaryRead) {
                    const refused = await move();
                    // A premature success must also pass the ordinary reader.
                    if (refused.statusCode === 200) expect(await ordinaryRead(clean || keepRunning ? memberId : owner.id)).toMatchObject({ ok: true });
                    expect(refused.statusCode, refused.body).toBe(409);
                    expect(refused.json()).toMatchObject({ ok: false, error: 'source_move_documents_unavailable',
                        current: { id: project.id, revision: project.revision } });
                    await withheld.get(missingArtifactId)!();
                    if (staleReceiptArtifactId) {
                        await db.artifact.update({ where: { id: staleReceiptArtifactId }, data: { bodyVersion: 2 } });
                        const stale = await move();
                        expect(stale.statusCode, stale.body).toBe(409);
                        expect(stale.json()).toMatchObject({ ok: false, error: 'source_move_documents_unavailable' });
                        await db.artifact.update({ where: { id: staleReceiptArtifactId }, data: { bodyVersion: 1 } });
                    }
                }
                const moved = await move();
                expect(moved.statusCode, moved.body).toBe(200);
                expect(moved.json()).toMatchObject({ ok: true, source: { owner: { kind: 'team', teamId: team.id }, repository },
                    ...(waiting ? { documentRecipientsAwaitingSignIn: [{ accountId: waiting.id, displayName: waiting.name }] } : {}) });
                if (ordinaryRead) {
                    expect(await ordinaryRead()).toMatchObject({ ok: true });
                    if (clean || keepRunning) expect(await ordinaryRead(memberId)).toMatchObject({ ok: true });
                }
            });
            const readServing = (actorAccountId: string) => inTx(tx => readArtifactHeaderForCallerInTx(tx, {
                actorAccountId, artifactId: serving.contentArtifactId!,
            }));
            expect(await readServing(memberId)).toMatchObject({ ok: true });
            expect(await readServing(plain.id)).toMatchObject({ ok: false });
        });
    it.each([
        ['rename', { name: 'Renamed in the authorized catalog' }],
        ['combined metadata edit', { name: 'Renamed in the authorized catalog', defaultRef: 'release', subdir: 'services/backend' }],
        ['subdirectory removal', { subdir: null }],
    ] as const)('replays a Source %s only through the current credential and publishes nothing for a no-op', async (edit, patch) => {
        const owner = await account();
        const reader = await createRotatedE2eeAccount();
        const outsider = await account();
        const team = await db.team.create({ data: { name: 'Source wake audience' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: reader.accountId, role: 'member' },
            { teamId: team.id, accountId: outsider.id, role: 'guest' },
        ] });
        const created = await source(owner.id, [{ principal: { kind: 'team', teamId: team.id }, level: 'view' }]);
        const initial = await inTx(tx => updateProjectSourceInTx(tx, owner.id, {
            serverId, sourceId: created.id, expectedRevision: created.revision,
            patch: { defaultRef: 'main', subdir: 'packages/app' },
        }));
        if (!initial.ok) throw new Error(`Preparing Source metadata failed: ${initial.error}`);
        const row = initial.source;
        const expectedName = 'name' in patch ? patch.name : row.name;
        const updatedMetadata = 'defaultRef' in patch
            ? { defaultRef: patch.defaultRef, subdir: patch.subdir }
            : { defaultRef: row.defaultRef, ...(edit === 'subdirectory removal' ? {} : { subdir: row.subdir }) };
        await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: {
            v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }],
        } } });
        const beforeRename = await db.account.findUniqueOrThrow({ where: { id: reader.accountId }, select: { seq: true } });
        const publish = vi.spyOn(eventRouter, 'emitUpdate');
        vi.stubEnv('HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED', '1');
        vi.stubEnv('HAPPIER_SOCKET_ADAPTER', 'memory');
        const app = createAuthenticatedTestApp();
        projectSourceRoutes(app);
        changesRoutes(app);
        const stopSocket = startSocket(app);
        const clients: ClientSocket[] = [];
        const received = () => publish.mock.calls.flatMap(([event]) => event.payload.body.t === 'account-change'
            && event.payload.body.entityIds?.includes(PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1)
            ? [{ accountId: event.userId, payload: UpdateContainerSchema.parse(event.payload) }] : []);
        try {
            const origin = await app.listen({ port: 0, host: '127.0.0.1' });
            const observe = async (qualified: boolean) => {
                const token = await auth.createToken(reader.accountId, undefined, {
                    signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
                    ...(qualified ? { authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] } : {}),
                });
                const client = connectSocket(origin, {
                    path: '/v1/updates', transports: ['websocket'], reconnection: false, autoConnect: false,
                    auth: { token, clientType: 'user-scoped', clientPurpose: 'sync',
                        ...buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
                        ...buildAccountChangeRowsSocketAuthV1(['account']) },
                });
                clients.push(client);
                const page = new Promise<ReturnType<typeof readPushedAccountChangesPageV1>>(resolve => {
                    client.on('update', update => {
                        const { body, seq } = UpdateContainerSchema.parse(update);
                        if (seq > beforeRename.seq && body.t === 'account-change'
                            && body.entityIds?.includes(PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1)) resolve(readPushedAccountChangesPageV1(body));
                    });
                });
                await new Promise<void>((resolve, reject) => {
                    client.once('connect', resolve);
                    client.once('connect_error', reject);
                    client.connect();
                });
                await client.timeout(7_500).emitWithAck('ping');
                return { page };
            };
            const [allowedSocket, deniedSocket] = await Promise.all([observe(true), observe(false)]);
            const updateSource = (expectedRevision: number) => app.inject({
                method: 'PATCH', url: `/v1/projects/sources/${row.id}`,
                headers: { 'x-test-user-id': owner.id },
                payload: { serverId, sourceId: row.id, expectedRevision, patch },
            });
            const renamed = await updateSource(row.revision);
            expect(renamed.statusCode).toBe(200);
            expect(renamed.json()).toMatchObject({ ok: true, source: { id: row.id, revision: row.revision + 1,
                name: expectedName, ...updatedMetadata } });
            if (edit === 'subdirectory removal') expect(renamed.json().source).not.toHaveProperty('subdir');
            const wakes = received();
            expect(wakes.map(({ accountId }) => accountId).sort()).toEqual([owner.id, reader.accountId].sort());
            for (const { payload } of wakes) {
                expect(JSON.stringify(payload)).not.toContain(expectedName);
            }

            const readChanges = async (evidence?: string) => {
                const response = await app.inject({
                    method: 'GET', url: `/v2/changes?after=${beforeRename.seq}&limit=200`,
                    headers: {
                        'x-test-user-id': reader.accountId,
                        'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION_PROTOCOL_VERSION),
                        ...(evidence ? { 'x-test-authentication-evidence': evidence } : {}),
                    },
                });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };
            const evidence = JSON.stringify([{ kind: 'home_method', methodId: 'key_challenge' }]);
            const unqualified = await readChanges();
            expect(JSON.stringify(unqualified)).not.toContain(expectedName);
            const qualified = await readChanges(evidence);
            expect(qualified.changes).toEqual(expect.arrayContaining([expect.objectContaining({ hint: expect.objectContaining({
                projectSourceChange: expect.objectContaining({
                    source: expect.objectContaining({ id: row.id, revision: row.revision + 1, name: expectedName, ...(edit === 'rename' ? {} : updatedMetadata) }),
                }),
            }) })]));
            if (edit === 'subdirectory removal') {
                const change = qualified.changes.find(({ hint }: { hint?: { projectSourceChange?: unknown } }) => hint?.projectSourceChange);
                expect(change.hint.projectSourceChange.source).not.toHaveProperty('subdir');
            }
            expect(unqualified.nextCursor).toBe(qualified.nextCursor);
            const [allowed, denied] = await Promise.all([allowedSocket.page, deniedSocket.page]);
            expect(allowed?.page).toMatchObject({ nextCursor: qualified.nextCursor, changes: qualified.changes });
            expect(denied?.page).toMatchObject({ nextCursor: unqualified.nextCursor, changes: unqualified.changes });

            await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: reader.accountId } });
            expect(JSON.stringify(await readChanges(evidence))).not.toContain(expectedName);
            publish.mockClear();
            const repeated = await updateSource(row.revision + 1);
            expect(repeated.statusCode).toBe(200);
            expect(received()).toEqual([]);
        } finally {
            for (const client of clients) client.disconnect();
            await stopSocket();
            eventRouter.clearIo();
            await app.close();
            publish.mockRestore();
            vi.unstubAllEnvs();
        }
    });
    it('projects the first Team Source and an audience transfer with absolute counts for only the affected Teams', async () => {
        const owner = await account();
        const reader = await account();
        const makeTeam = (name: string) => db.team.create({ data: { name, memberships: { create: [
            { accountId: owner.id, role: 'owner' }, { accountId: reader.id, role: 'member' },
        ] } } });
        const first = await makeTeam('Source received first');
        const second = await makeTeam('Source received second');
        const unrelated = await makeTeam('Unrelated existing Sources');
        const grant = (teamId: string) => ({ principal: { kind: 'team' as const, teamId }, level: 'view' as const });
        await source(owner.id, [grant(unrelated.id)]);
        const moving = await source(owner.id);
        await withAuthenticatedTestApp(app => { projectSourceRoutes(app); changesRoutes(app); }, async app => {
            const submit = async (target: string, revision: number) => {
                const before = await db.account.findUniqueOrThrow({ where: { id: reader.id }, select: { seq: true } });
                const updated = await app.inject({
                    method: 'PATCH', url: `/v1/projects/sources/${moving.id}`,
                    headers: { 'x-test-user-id': owner.id },
                    payload: { serverId, sourceId: moving.id, expectedRevision: revision, patch: { audience: [grant(target)] } },
                });
                expect(updated.statusCode, updated.body).toBe(200);
                expect(updated.json()).toMatchObject({ ok: true, source: { id: moving.id, revision: revision + 1 } });
                const response = await app.inject({
                    method: 'GET', url: `/v2/changes?after=${before.seq}&limit=200`,
                    headers: {
                        'x-test-user-id': reader.id,
                        'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION_PROTOCOL_VERSION),
                    },
                });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json().changes).toHaveLength(1);
                return response.json().changes[0].hint?.projectSourceChange;
            };
            expect(await submit(first.id, moving.revision)).toMatchObject({
                kind: 'catalog',
                source: { id: moving.id, revision: moving.revision + 1 },
                canManage: false,
                teams: [{ teamId: first.id, count: 1 }],
            });
            const moved = await submit(second.id, moving.revision + 1);
            expect(moved).toMatchObject({
                kind: 'catalog',
                source: { id: moving.id, revision: moving.revision + 2 },
                canManage: false,
            });
            expect(moved.teams).toHaveLength(2);
            expect(moved.teams).toEqual(expect.arrayContaining([
                expect.objectContaining({ teamId: first.id, count: 0 }),
                expect.objectContaining({ teamId: second.id, count: 1 }),
            ]));
        });
    });

    it('replays one create intent as current state, refusing changed payloads and deleted rows without duplicating', async () => {
        const owner = await account();
        const input = { serverId, requestKey: 'one-create-intent', name: 'Retry source', repository };
        const create = () => inTx(tx => createProjectSourceInTx(tx, owner.id, input));
        const first = await create(); expect(first.ok).toBe(true); if (!first.ok) return;
        expect(await create()).toEqual(first);
        expect(await inTx(tx => createProjectSourceInTx(tx, owner.id, { ...input, name: 'Different intent' }))).toEqual({ ok: false, error: 'source_conflict' });
        const updated = await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: first.source.id, expectedRevision: first.source.revision, patch: { name: 'Current source' } }));
        expect(updated.ok).toBe(true); if (!updated.ok) return;
        expect(await create()).toEqual(updated);
        expect(await inTx(tx => deleteProjectSourceInTx(tx, owner.id, { serverId, sourceId: first.source.id, expectedRevision: updated.source.revision }))).toMatchObject({ ok: true });
        expect(await create()).toEqual({ ok: false, error: 'source_conflict' });
        expect(await db.projectSource.count({ where: { createdByAccountId: owner.id, deletedAt: null } })).toBe(0);
        expect(await db.projectSource.count({ where: { createdByAccountId: owner.id } })).toBe(1);
    });
    it('uses current Team and group lifetimes for reads; ordinary audience cannot edit and revoked access cannot use metadata', async () => {
        const [owner, member, outsider] = await Promise.all([account(), account(), account()]);
        const team = await db.team.create({ data: { name: 'Source team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'member' } });
        const row = await source(owner.id, [{ principal: { kind: 'team', teamId: team.id }, level: 'view' }]);
        const input = { serverId, sourceId: row.id };
        expect(await inTx(tx => readProjectSourceInTx(tx, member.id, input))).toMatchObject({ ok: true, canManage: false, source: { id: row.id } });
        expect(await inTx(tx => readProjectSourceInTx(tx, outsider.id, input))).toEqual({ ok: false, error: 'source_unavailable' });
        await db.account.update({ where: { id: outsider.id }, data: { homeRole: 'admin' } });
        expect(await inTx(tx => readProjectSourceInTx(tx, outsider.id, input))).toEqual({ ok: false, error: 'source_unavailable' });
        expect(await inTx(tx => updateProjectSourceInTx(tx, member.id, { ...input, expectedRevision: row.revision, patch: { name: 'Unauthorized' } }))).toEqual({ ok: false, error: 'source_access_denied' });
        await db.teamMembership.update({ where: { id: membership.id }, data: { role: 'guest' } });
        expect(await inTx(tx => readProjectSourceInTx(tx, member.id, input))).toEqual({ ok: false, error: 'source_unavailable' });
        await db.teamMembership.update({ where: { id: membership.id }, data: { role: 'member' } });
        await db.team.update({ where: { id: team.id }, data: { archivedAt: new Date() } });
        expect(await inTx(tx => readProjectSourceInTx(tx, member.id, input))).toEqual({ ok: false, error: 'source_unavailable' });
        await db.team.update({ where: { id: team.id }, data: { archivedAt: null } });
        await db.teamMembership.update({ where: { id: membership.id }, data: { status: 'suspended' } });
        expect(await inTx(tx => readProjectSourceInTx(tx, member.id, input))).toEqual({ ok: false, error: 'source_unavailable' });
        expect(await inTx(tx => listProjectSourcesInTx(tx, member.id, { serverId }))).toMatchObject({ ok: true, sources: [] });
        await db.teamMembership.update({ where: { id: membership.id }, data: { status: 'active', role: 'admin' } });
        expect(await inTx(tx => readProjectSourceInTx(tx, member.id, input))).toMatchObject({ ok: true, canManage: true });
        expect(await inTx(tx => updateProjectSourceInTx(tx, member.id, { ...input, expectedRevision: row.revision, patch: { name: 'Managed' } }))).toMatchObject({ ok: true, source: { name: 'Managed' } });
        await db.teamMembership.update({ where: { id: membership.id }, data: { role: 'member' } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Contributors') } });
        await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id, nativeContribution: true } });
        const grouped = await source(owner.id, [{ principal: { kind: 'group', teamId: team.id, groupId: group.id }, level: 'view' }]);
        expect(await inTx(tx => readProjectSourceInTx(tx, member.id, { serverId, sourceId: grouped.id }))).toMatchObject({ ok: true });
        await db.teamMembership.update({ where: { id: membership.id }, data: { role: 'guest' } });
        expect(await inTx(tx => readProjectSourceInTx(tx, member.id, { serverId, sourceId: grouped.id }))).toMatchObject({ ok: true });
        await db.teamMembership.update({ where: { id: membership.id }, data: { role: 'member' } });
        const administrator = await account();
        await db.teamMembership.create({ data: { teamId: team.id, accountId: administrator.id, role: 'admin' } });
        const changed = await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: grouped.id, expectedRevision: grouped.revision, patch: { name: 'Group source update' } }));
        expect(changed).toMatchObject({ ok: true });
        expect(await inTx(tx => readProjectSourceInTx(tx, administrator.id, { serverId, sourceId: grouped.id })))
            .toEqual({ ok: false, error: 'source_unavailable' });
        // Change notices follow the one reader census, like read admission (SEC-L12-1116-TS-F N1).
        expect(await db.accountChange.count({ where: { accountId: administrator.id, entityId: { startsWith: PROJECT_SOURCE_ROW_CHANGE_ENTITY_PREFIX_V1 } } })).toBe(0);
        await db.teamGroup.update({ where: { id: group.id }, data: { archivedAt: new Date() } });
        expect(await inTx(tx => readProjectSourceInTx(tx, member.id, { serverId, sourceId: grouped.id }))).toEqual({ ok: false, error: 'source_unavailable' });
    });
    it('keeps one Source audience census equal to read admission: Group readers only, never outside Team admins', async () => {
        const [owner, administrator, member, guest] = await Promise.all([account(), account(), account(), account()]);
        const team = await db.team.create({ data: { name: 'Defaults audience' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: administrator.id, role: 'admin' } });
        const memberships = await Promise.all([member, guest].map(value => db.teamMembership.create({
            data: { teamId: team.id, accountId: value.id, role: 'member' },
        })));
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Defaults readers') } });
        await Promise.all(memberships.map(value => db.teamGroupMembership.create({ data: {
            teamId: team.id, teamGroupId: group.id, teamMembershipId: value.id, nativeContribution: true,
        } })));
        await db.teamMembership.update({ where: { id: memberships[1].id }, data: { role: 'guest' } });
        const row = await source(owner.id, [{ principal: { kind: 'group', teamId: team.id, groupId: group.id }, level: 'view' }]);
        const selected = { serverId, sourceId: row.id };
        expect(await inTx(tx => readProjectSourceInTx(tx, administrator.id, selected)))
            .toEqual({ ok: false, error: 'source_unavailable' });
        expect(await inTx(tx => readProjectSourceInTx(tx, guest.id, selected))).toMatchObject({ ok: true });
        const [readers] = await inTx(tx => resolveProjectSourceAudiencesInTx(tx, [row]));
        expect(new Set(readers)).toEqual(new Set([owner.id, member.id, guest.id]));
    });
    it('accepts the audience as it is from somebody who may manage only one of its Teams', async () => {
        const [owner, manager] = await Promise.all([account(), account()]);
        const [managed, other] = await Promise.all(['Managed', 'Other'].map(name => db.team.create({ data: { name } })));
        await db.teamMembership.createMany({ data: [
            ...[managed, other].map(team => ({ teamId: team!.id, accountId: owner.id, role: 'owner' as const })),
            { teamId: managed!.id, accountId: manager.id, role: 'admin' }] });
        const audience = [managed, other].map(team => ({ principal: { kind: 'team', teamId: team!.id }, level: 'view' }));
        const shared = await source(owner.id, audience);
        const save = (patch: object) => inTx(tx => updateProjectSourceInTx(tx, manager.id, { serverId, sourceId: shared.id, expectedRevision: shared.revision, patch }));
        expect(await save({ audience: [...audience].reverse() })).toMatchObject({ ok: false });
        expect(await save({ name: 'Renamed', audience })).toMatchObject({ ok: true, source: { name: 'Renamed', audience } });
    });
    it('lets only the Source owner side write project Session defaults; an audience Team admin reads them', async () => {
        const [ownerAdmin, audienceAdmin] = await Promise.all([account(), account()]);
        const [ownerTeam, audienceTeam] = await Promise.all([db.team.create({ data: { name: 'Defaults owner' } }),
            db.team.create({ data: { name: 'Defaults audience' } })]);
        await db.teamMembership.create({ data: { teamId: ownerTeam.id, accountId: ownerAdmin.id, role: 'owner' } });
        await db.teamMembership.create({ data: { teamId: audienceTeam.id, accountId: ownerAdmin.id, role: 'owner' } });
        await db.teamMembership.create({ data: { teamId: audienceTeam.id, accountId: audienceAdmin.id, role: 'admin' } });
        const created = await inTx(tx => createProjectSourceInTx(tx, ownerAdmin.id, { serverId, requestKey: crypto.randomUUID(),
            name: 'Team defaults', owner: { kind: 'team', teamId: ownerTeam.id },
            audience: [{ principal: { kind: 'team', teamId: audienceTeam.id }, level: 'view' }] }));
        if (!created.ok) throw new Error(created.error);
        const selected = { serverId, sourceId: created.source.id };
        const defaults = { approvalProfileId: null };
        const saved = await inTx(tx => updateProjectSourceInTx(tx, ownerAdmin.id, { ...selected,
            expectedRevision: created.source.revision, patch: { sessionDefaults: { expectedRevision: 'absent', defaults } } }));
        expect(saved).toMatchObject({ ok: true, canManageSessionDefaults: true, sessionDefaults: { revision: 1, defaults } });
        expect(await inTx(tx => readProjectSourceInTx(tx, audienceAdmin.id, selected))).toMatchObject({
            ok: true, canManage: true, canManageSessionDefaults: false, sessionDefaults: { revision: 1, defaults } });
        expect(await inTx(tx => updateProjectSourceInTx(tx, audienceAdmin.id, { ...selected,
            expectedRevision: created.source.revision, patch: { sessionDefaults: { expectedRevision: 1, defaults: null } } })))
            .toEqual({ ok: false, error: 'source_access_denied' });
        expect(await db.projectSourceSessionDefaults.findUnique({ where: { sourceId: created.source.id } }))
            .toMatchObject({ revision: 1, defaults });
    });
    it('keeps a newer choice through a legacy shared Project replacement', async () => {
        const owner = await account();
        const created = await inTx(tx => createProjectSourceInTx(tx, owner.id, { serverId, requestKey: crypto.randomUUID(),
            name: 'Defaults', owner: { kind: 'account', accountId: owner.id }, audience: [] }));
        if (!created.ok) throw new Error(created.error);
        const selected = { serverId, sourceId: created.source.id };
        const settings = { coordinationHelperQuietReport: { afterMinutes: null } };
        const save = (expectedRevision: number | 'absent', defaults: { approvalProfileId?: null; settings?: typeof settings }) =>
            inTx(tx => updateProjectSourceInTx(tx, owner.id, { ...selected,
                expectedRevision: created.source.revision, patch: { sessionDefaults: { expectedRevision, defaults } } }));
        expect(await save('absent', { settings, approvalProfileId: null })).toMatchObject({ ok: true });
        expect(await save(1, {})).toMatchObject({ ok: true });
        expect(await inTx(tx => readProjectSourceInTx(tx, owner.id, selected))).toMatchObject({
            ok: true, sessionDefaults: { revision: 2, defaults: { settings } },
        });
        expect((await db.projectSourceSessionDefaults.findUniqueOrThrow({ where: { sourceId: selected.sourceId } })).defaults)
            .toEqual({ settings });
    });
    it('keeps a legacy Project reader and save acknowledgment usable when a current client stores choices', async () => {
        // The pre-settings ProjectSourceV1 decoder at 3e54fdd70e8b has strict success,
        // revision, and defaults objects. Pin its known defaults keys while reusing their validators.
        const { placement, approvalProfileId, subagentsCrewId, permissionModeByAgentTargetKey, modelByAgentTargetKey,
            connectedServicesByAgentTargetKey, defaultAgentTarget, startAsPresetId, preferredLocalCheckout } = ProjectSessionDefaultsV1Schema.shape;
        const legacyDefaults = z.strictObject({
            placement, approvalProfileId, subagentsCrewId, permissionModeByAgentTargetKey, modelByAgentTargetKey,
            connectedServicesByAgentTargetKey, defaultAgentTarget, startAsPresetId, preferredLocalCheckout,
        });
        const legacyReadSuccess = z.strictObject({
            ok: z.literal(true), source: ProjectSourceV1Schema, canManage: z.boolean(),
            canManageOwner: z.optional(z.boolean()), canManageSessionDefaults: z.optional(z.boolean()),
            sessionDefaults: z.optional(z.strictObject({ revision: z.number().check(z.int(), z.nonnegative()), defaults: z.nullable(legacyDefaults) })),
            setupLink: z.optional(z.nullable(z.string())),
        });
        const legacySaveSuccess = z.extend(legacyReadSuccess, {
            documentRecipientsAwaitingSignIn: z.optional(z.array(z.strictObject({ accountId: z.string(), displayName: z.nullable(z.string()) }))),
        });

        const [owner, editor] = await Promise.all([account(), account()]);
        const team = await db.team.create({ data: { name: 'Project defaults editors', memberships: { create: [
            { accountId: owner.id, role: 'owner' }, { accountId: editor.id, role: 'admin' },
        ] } } });
        const currentHeaders = { 'x-test-user-id': owner.id, accept: LEVELED_SESSION_SETTINGS_HTTP_PROJECTION_V1 };
        const legacyHeaders = { 'x-test-user-id': editor.id };
        const settings = { coordinationHelperQuietReport: { afterMinutes: null } };
        await withAuthenticatedTestApp(projectSourceRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/projects/sources', headers: currentHeaders, payload: {
                serverId, requestKey: crypto.randomUUID(), name: 'Project defaults',
                owner: { kind: 'team', teamId: team.id }, audience: [],
            } });
            expect(created.statusCode, created.body).toBe(200);
            const { id: sourceId, revision } = legacyReadSuccess.parse(created.json()).source;
            const sourceUrl = `/v1/projects/sources/${sourceId}`;
            const readUrl = `${sourceUrl}?serverId=${serverId}`;
            const expectedLeaf = { revision: 1, defaults: { preferredLocalCheckout: 'same_folder', settings } };
            const stored = await app.inject({ method: 'PATCH', url: sourceUrl, headers: currentHeaders, payload: {
                serverId, sourceId, expectedRevision: revision, patch: { sessionDefaults: { expectedRevision: 'absent', defaults: expectedLeaf.defaults } },
            } });
            expect(stored.statusCode, stored.body).toBe(200);
            expect(ProjectSourcesUpdateOutputV1Schema.parse(stored.json())).toMatchObject({ ok: true, sessionDefaults: expectedLeaf });

            const oldRead = await app.inject({ method: 'GET', url: readUrl, headers: legacyHeaders });
            expect(oldRead.statusCode, oldRead.body).toBe(200);
            const opened = legacyReadSuccess.parse(oldRead.json());
            expect(opened.sessionDefaults).toEqual({ revision: 1, defaults: { preferredLocalCheckout: 'same_folder' } });
            expect(opened.canManageSessionDefaults).toBe(true);
            expect(oldRead.headers.vary?.toString().toLowerCase().split(/,\s*/)).toContain('accept');
            expect(oldRead.headers.etag).toEqual(expect.any(String));

            const optedInWithOldTag = await app.inject({ method: 'GET', url: readUrl, headers: {
                ...currentHeaders, 'if-none-match': oldRead.headers.etag,
            } });
            expect(optedInWithOldTag.statusCode, optedInWithOldTag.body).toBe(200);
            expect(ProjectSourcesReadOutputV1Schema.parse(optedInWithOldTag.json())).toMatchObject({ ok: true, sessionDefaults: expectedLeaf });
            expect(optedInWithOldTag.headers.etag).not.toEqual(oldRead.headers.etag);
            const conditional = await app.inject({ method: 'GET', url: readUrl, headers: {
                ...currentHeaders, 'if-none-match': optedInWithOldTag.headers.etag,
            } });
            expect(conditional.statusCode).toBe(304);
            expect(conditional.headers.vary?.toString().toLowerCase().split(/,\s*/)).toContain('accept');

            const saved = await app.inject({ method: 'PATCH', url: sourceUrl, headers: legacyHeaders, payload: {
                serverId, sourceId, expectedRevision: opened.source.revision,
                patch: { sessionDefaults: { expectedRevision: opened.sessionDefaults?.revision, defaults: { preferredLocalCheckout: 'own_worktree' } } },
            } });
            expect(saved.statusCode, saved.body).toBe(200);
            expect(legacySaveSuccess.parse(saved.json()).sessionDefaults)
                .toEqual({ revision: 2, defaults: { preferredLocalCheckout: 'own_worktree' } });

            const requestBatch = (headers: typeof legacyHeaders) => app.inject({
                method: 'POST', url: PROJECT_SOURCES_READ_BATCH_PATH_V1, headers, payload: { sourceIds: [sourceId, 'absent-source'] },
            });
            const oldBatch = await requestBatch(legacyHeaders);
            expect(oldBatch.statusCode, oldBatch.body).toBe(200);
            const legacyRow = z.strictObject({ sourceId: z.string(), result: legacyReadSuccess }).parse(oldBatch.json().results[0]);
            expect(legacyRow.result.sessionDefaults).toEqual({ revision: 2, defaults: { preferredLocalCheckout: 'own_worktree' } });
            const reopened = await requestBatch(currentHeaders);
            expect(reopened.statusCode, reopened.body).toBe(200);
            expect(ProjectSourcesReadBatchOutputV1Schema.parse(reopened.json())).toMatchObject({ results: [
                { sourceId, result: { ok: true, sessionDefaults: { revision: 2, defaults: { preferredLocalCheckout: 'own_worktree', settings } } } },
                { sourceId: 'absent-source', result: { ok: false, error: 'source_unavailable' } },
            ] });
        });
    });
    it('keeps overlapping direct and Team access independent and pages only authorized matching metadata', async () => {
        const [owner, member, outsider] = await Promise.all([account(), account(), account()]);
        const team = await db.team.create({ data: { name: 'Overlapping' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'member' } });
        await makeShareEligibleForTest(owner.id, member.id);
        const first = await source(owner.id, [{ principal: { kind: 'account', accountId: member.id }, level: 'view' }, { principal: { kind: 'team', teamId: team.id }, level: 'view' }]);
        const second = await source(owner.id, [{ principal: { kind: 'account', accountId: member.id }, level: 'view' }]);
        await source(outsider.id);
        await db.teamMembership.update({ where: { id: membership.id }, data: { status: 'suspended' } });
        expect(await inTx(tx => readProjectSourceInTx(tx, member.id, { serverId, sourceId: first.id }))).toMatchObject({ ok: true, canManage: false });
        const page = await inTx(tx => listProjectSourcesInTx(tx, member.id, { serverId, query: 'acme/repo', limit: 1 }));
        expect(page).toMatchObject({ ok: true, sources: [expect.objectContaining({ id: [first.id, second.id].sort()[0] })], coverage: { complete: false, nextCursor: expect.any(String) } });
        if (!page.ok || !page.coverage.nextCursor) return;
        expect(await inTx(tx => listProjectSourcesInTx(tx, member.id, { serverId, query: 'acme/repo', limit: 1, cursor: page.coverage.nextCursor }))).toMatchObject({ ok: true, sources: [expect.objectContaining({ id: [first.id, second.id].sort()[1] })], coverage: { complete: true, nextCursor: null } });
    });
    it('finds both spellings of an accented Source name across SQLite pages', async () => {
        const owner = await account();
        const names = ['Équipe Service', 'équipe Tools', 'Equipe Plain'];
        const sources = [];
        for (const name of names) {
            const result = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId, requestKey: crypto.randomUUID(), name, repository,
            }));
            if (!result.ok) throw new Error(result.error);
            sources.push(result.source);
        }
        const [first, second] = sources.slice(0, 2).map(row => row.id).sort();

        await withAuthenticatedTestApp(projectSourceRoutes, async app => {
            for (const spelling of ['Équipe', 'équipe']) {
                const query = new URLSearchParams({ serverId, query: spelling, limit: '1' });
                const headers = { 'x-test-user-id': owner.id };
                const page = await app.inject({ method: 'GET', url: `/v1/projects/sources?${query}`, headers });
                expect(page.statusCode, page.body).toBe(200);
                expect(page.json()).toMatchObject({
                    ok: true, sources: [{ id: first }], coverage: { complete: false, nextCursor: first },
                });
                query.set('cursor', page.json().coverage.nextCursor);
                const continuation = await app.inject({ method: 'GET', url: `/v1/projects/sources?${query}`, headers });
                expect(continuation.statusCode, continuation.body).toBe(200);
                expect(continuation.json()).toMatchObject({
                    ok: true, sources: [{ id: second }], coverage: { complete: true, nextCursor: null },
                });
            }
        });
    });
    it('limits a Team Source page to its addressed Team admission and consumes the actual continuation', async () => {
        const [owner, member, guest] = await Promise.all([account(), account(), account()]);
        const team = await db.team.create({ data: { name: 'Addressed Source Team', memberships: { create: [
            { accountId: owner.id, role: 'owner' }, { accountId: member.id, role: 'member' }, { accountId: guest.id, role: 'guest' },
        ] } } });
        const other = await db.team.create({ data: { name: 'Unrelated Source Team', memberships: { create: [
            { accountId: owner.id, role: 'owner' }, { accountId: member.id, role: 'member' }, { accountId: guest.id, role: 'member' },
        ] } } });
        const memberRecord = await db.teamMembership.findFirstOrThrow({ where: { accountId: member.id, teamId: other.id } });
        const unrelatedGroup = await db.teamGroup.create({ data: { name: storedPlainPrivateLabel('Unrelated Group'), teamId: other.id } });
        await db.teamGroupMembership.create({ data: { teamId: other.id, teamGroupId: unrelatedGroup.id,
            teamMembershipId: memberRecord.id, nativeContribution: true } });
        const share = (teamId: string) => ({ principal: { kind: 'team', teamId }, level: 'view' });
        const first = await source(owner.id, [share(team.id)]);
        const second = await source(owner.id, [share(team.id), share(other.id)]);
        await source(owner.id, [share(other.id)]);
        const [lower, higher] = [first.id, second.id].sort();

        await withAuthenticatedTestApp(projectSourceRoutes, async app => {
            const read = async (accountId: string, cursor?: string) => {
                const query = new URLSearchParams({ serverId, sharedWithTeamId: team.id, limit: '1' });
                if (cursor) query.set('cursor', cursor);
                return app.inject({ method: 'GET', url: `/v1/projects/sources?${query}`, headers: { 'x-test-user-id': accountId } });
            };
            const membershipReads: string[] = [];
            const unrelatedReads: string[] = [];
            const stop = observeSqliteRequests({ before: request => {
                if (request.model === 'TeamMembership' && request.action === 'findMany') {
                    membershipReads.push(request.model);
                }
                if ((request.model === 'Team' || request.model === 'TeamMembership' || request.model === 'TeamGroupMembership')
                    && (JSON.stringify(request.args) ?? '').includes(other.id)) unrelatedReads.push(request.model);
            } });
            try {
                const response = await read(member.id);
                expect(response.statusCode, response.body).toBe(200);
                const page = response.json();
                expect(page).toMatchObject({ ok: true, sources: [{ id: lower }], coverage: { complete: false, nextCursor: lower } });
                const continuation = await read(member.id, page.coverage.nextCursor);
                expect(continuation.statusCode, continuation.body).toBe(200);
                expect(continuation.json()).toMatchObject({
                    ok: true, sources: [{ id: higher }], coverage: { complete: true, nextCursor: null },
                });
            } finally { stop(); }
            const guestPage = await read(guest.id);
            expect(guestPage.statusCode, guestPage.body).toBe(200);
            expect(guestPage.json()).toMatchObject({
                ok: true, sources: [{ id: second.id }], coverage: { complete: true, nextCursor: null },
            });
            console.info('Two addressed Source pages', { membershipReads: membershipReads.length, unrelatedReads });
            expect.soft(membershipReads).toHaveLength(2);
            expect(unrelatedReads).toEqual([]);
        });
    });

    it('attaches independent exact documents under CAS without granting rights; detach and delete retain document bytes and grants', async () => {
        const [owner, recipient] = await Promise.all([account(), account()]);
        await makeShareEligibleForTest(owner.id, recipient.id);
        const row = await source(owner.id, [{ principal: { kind: 'account', accountId: recipient.id }, level: 'view' }]);
        async function artifact(kind = 'widget-area-layout.v1') {
            return db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, v: 1 })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ value: 'intact' })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), headerVersion: 1, bodyVersion: 1 } });
        }
        const [a, b, wrong] = await Promise.all([artifact(), artifact(), artifact('workflow-definition.v1')]);
        await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: b.id, accountId: recipient.id, accessLevel: 'view', createdByAccountId: owner.id } });
        const attach = (id: string, expectedRevision: number) => inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: row.id, expectedRevision, patch: { attachment: { kind: 'attach', attachment: { purpose: 'dashboard', ref: { kind: 'doc', artifactId: id } } } } }));
        const foreignAttachment = { purpose: 'dashboard', ref: { kind: 'doc', artifactId: wrong.id, serverId: 'foreign-home' } };
        const foreign = await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: row.id, expectedRevision: row.revision,
            patch: { attachment: { kind: 'attach', attachment: foreignAttachment } } }));
        expect(foreign).toMatchObject({ ok: true, source: { attachments: [foreignAttachment] } });
        if (!foreign.ok) return;
        // The foreign ref cannot substitute the local same-id workflow header; local admission still refuses it.
        expect(await attach(wrong.id, foreign.source.revision)).toEqual({ ok: false, error: 'artifact_wrong_kind' });
        const first = await attach(a.id, foreign.source.revision); expect(first.ok).toBe(true); if (!first.ok) return;
        expect(await attach(a.id, first.source.revision)).toEqual(first);
        expect(await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: row.id, expectedRevision: first.source.revision,
            patch: { attachment: { kind: 'attach', attachment: { purpose: 'dashboard', ref: { kind: 'doc', artifactId: a.id, serverId } } } } }))).toEqual(first);
        const foreignSameId = { purpose: 'dashboard', ref: { kind: 'doc', artifactId: a.id, serverId: 'foreign-home' } };
        const qualified = await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: row.id, expectedRevision: first.source.revision,
            patch: { attachment: { kind: 'attach', attachment: foreignSameId } } }));
        expect(qualified.ok).toBe(true); if (!qualified.ok) return;
        const second = await attach(b.id, qualified.source.revision); expect(second.ok).toBe(true); if (!second.ok) return;
        expect(await attach(a.id, row.revision)).toMatchObject({ ok: false, error: 'source_conflict', current: { revision: second.source.revision } });
        const detached = await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: row.id, expectedRevision: second.source.revision, patch: { attachment: { kind: 'detach', purpose: 'dashboard', ref: { kind: 'doc', artifactId: a.id } } } }));
        expect(detached.ok).toBe(true); if (!detached.ok) return;
        expect(detached.source.attachments).toEqual([foreignAttachment, foreignSameId, { purpose: 'dashboard', ref: { kind: 'doc', artifactId: b.id } }]);
        const foreignDetached = await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: row.id, expectedRevision: detached.source.revision,
            patch: { attachment: { kind: 'detach', purpose: 'dashboard', ref: foreignSameId.ref } } }));
        expect(foreignDetached).toMatchObject({ ok: true, source: { attachments: [foreignAttachment, { purpose: 'dashboard', ref: { kind: 'doc', artifactId: b.id } }] } });
        if (!foreignDetached.ok) return;
        expect(await db.artifactGrant.count({ where: { principalKind: 'account', artifactId: a.id } })).toBe(0);
        expect(await inTx(tx => deleteProjectSourceInTx(tx, owner.id, { serverId, sourceId: row.id, expectedRevision: foreignDetached.source.revision }))).toMatchObject({ ok: true });
        expect((await db.artifact.findUniqueOrThrow({ where: { id: b.id } })).body).toEqual(b.body);
        expect(await db.artifactGrant.count({ where: { principalKind: 'account', artifactId: b.id } })).toBe(1);
    });
    it('attaches one readable Design revision to a Team Source without giving Source-only readers Artifact rights', async () => {
        const [owner, member, sourceViewer] = await Promise.all([account(), account(), account()]);
        await makeShareEligibleForTest(owner.id, sourceViewer.id);
        const team = await db.team.create({ data: { name: 'Design team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'member' } });
        const created = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, owner: { kind: 'team', teamId: team.id }, name: 'Design Source', requestKey: crypto.randomUUID(),
            audience: [{ principal: { kind: 'account', accountId: sourceViewer.id }, level: 'view' }],
        }));
        if (!created.ok) throw new Error(created.error);
        const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, v: 1 })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ value: 'Design' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), headerVersion: 1, bodyVersion: 2 } });
        await db.artifactRevision.create({ data: { artifactId: artifact.id, bodyVersion: 1, body: artifact.body } });
        await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: artifact.id, teamId: team.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        const ref = { kind: 'design_system', artifactId: artifact.id };
        const sourceId = created.source.id;
        const attach = (bodyVersion: number, expectedRevision: number, kind: 'pinned' | 'published') =>
            inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId, expectedRevision, patch: {
                attachment: { kind: 'attach', attachment: { purpose: 'design_system', ref, revision: { kind, bodyVersion } } },
                designBreakpoints: [1200, 390],
            } }));
        expect(await attach(3, created.source.revision, 'published')).toEqual({ ok: false, error: 'artifact_unavailable' });
        const pinned = await attach(1, created.source.revision, 'pinned');
        if (!pinned.ok) throw new Error(pinned.error);
        const lasting = await getOrCreateServerIdentityId();
        const attachQualified = (home: string) => inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId,
            expectedRevision: pinned.source.revision, patch: { attachment: { kind: 'attach', attachment: { purpose: 'design_system',
                ref: { ...ref, serverId: home }, revision: { kind: 'pinned', bodyVersion: 1 } } } } }));
        expect(await attachQualified('another-home')).toEqual({ ok: false, error: 'artifact_unavailable' });
        const qualified = await attachQualified(lasting);
        if (!qualified.ok) throw new Error(qualified.error);
        const published = await attach(2, qualified.source.revision, 'published');
        expect(published).toMatchObject({ ok: true, source: { designBreakpoints: [1200, 390],
            attachments: [{ purpose: 'design_system', ref, revision: { kind: 'published', bodyVersion: 2 } }] } });
        for (const actor of [member, sourceViewer]) {
            expect(await inTx(tx => readProjectSourceInTx(tx, actor.id, { serverId, sourceId })))
                .toMatchObject({ ok: true, source: { id: sourceId, designBreakpoints: [1200, 390] } });
        }
        expect(await inTx(tx => readArtifactHeaderForCallerInTx(tx, { actorAccountId: member.id, artifactId: artifact.id })))
            .toMatchObject({ ok: true });
        expect(await inTx(tx => readArtifactHeaderForCallerInTx(tx, { actorAccountId: sourceViewer.id, artifactId: artifact.id })))
            .toEqual({ ok: false, error: 'artifact_not_found' });
    });
    it('setup attachment admits the author draft and refuses a borrowed readable Artifact', async () => {
        const [publisher, reader] = await Promise.all([account(), account()]);
        await db.account.update({ where: { id: publisher.id }, data: { name: 'Mara Lind' } });
        await makeShareEligibleForTest(publisher.id, reader.id);
        const row = await source(reader.id);
        const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: publisher.id,
            kind: PROJECT_SETUP_ARTIFACT_STORED_KIND_V1,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'project_setup.v1', title: 'Setup' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify({ kind: 'project_setup.v1', manifest: { version: 1 } }) })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), headerVersion: 1, bodyVersion: 1 } });
        await db.artifactGrant.create({ data: { artifactId: artifact.id, principalKind: 'account', accountId: reader.id,
            accessLevel: 'view', createdByAccountId: publisher.id } });
        const attachment = { purpose: 'setup', ref: { kind: 'doc', artifactId: artifact.id }, contentRevision: { headerVersion: 1, bodyVersion: 1 } };
        const attach = (actorAccountId: string, sourceId: string, expectedRevision: number) => inTx(tx => updateProjectSourceInTx(tx, actorAccountId,
            { serverId, sourceId, expectedRevision, patch: { attachment: { kind: 'attach', attachment } } }));
        expect(await attach(reader.id, row.id, row.revision)).toEqual({ ok: false, error: 'artifact_unavailable' });
        const ownSource = await source(publisher.id);
        const preparedSource = await inTx(tx => updateProjectSourceInTx(tx, publisher.id, { serverId, sourceId: ownSource.id,
            expectedRevision: ownSource.revision,
            patch: { audience: [{ principal: { kind: 'account', accountId: reader.id }, level: 'view' }] } }));
        if (!preparedSource.ok) throw new Error(preparedSource.error);
        await db.artifactGrant.deleteMany({ where: { artifactId: artifact.id } });
        const { readArtifactRecipientCensusInTx } = await import('@/app/artifacts/artifactAccessService');
        const preparing = { actorAccountId: publisher.id, artifactId: artifact.id, projectSourceId: ownSource.id };
        const census = await inTx(tx => readArtifactRecipientCensusInTx(tx, preparing));
        expect(census).toMatchObject({ ok: true, value: { recipients: expect.arrayContaining([
            expect.objectContaining({ recipientAccountId: reader.id }),
        ]) } });
        const attached = await attach(publisher.id, ownSource.id, preparedSource.source.revision);
        expect(attached).toMatchObject({ ok: true, source: { attachments: [attachment] } });
        if (!attached.ok) throw new Error(attached.error);
        const publishedAttachment = {
            ...attachment,
            publishedBy: { accountId: publisher.id, displayName: 'Mara Lind' },
            publishedAt: expect.any(Number),
        };
        expect(attached.source.attachments).toMatchObject([publishedAttachment]);
        expect(await attach(publisher.id, ownSource.id, attached.source.revision)).toMatchObject({
            ok: true, source: { revision: attached.source.revision, attachments: attached.source.attachments },
        });
        await db.artifactGrant.deleteMany({ where: { artifactId: artifact.id } });
        const shared = await inTx(tx => updateProjectSourceInTx(tx, publisher.id, { serverId, sourceId: ownSource.id,
            expectedRevision: attached.source.revision,
            patch: { audience: [{ principal: { kind: 'account', accountId: reader.id }, level: 'view' }] } }));
        expect(shared).toMatchObject({ ok: true });
        const { readArtifactForCallerInTx, readArtifactHeaderForCallerInTx } = await import('@/app/artifacts/artifactAccessService');
        const selected = { actorAccountId: reader.id, artifactId: artifact.id, projectSourceId: ownSource.id };
        const bodyReads: unknown[] = [];
        const stop = observeSqliteRequests({ before: request => {
            if (request.model !== 'Artifact' || !request.action.startsWith('find')) return;
            const args = request.args as { where?: { id?: string }; select?: { body?: boolean } };
            if (!args.select || args.select.body === true) bodyReads.push(args.where?.id);
        } });
        try {
            expect(await inTx(tx => listProjectSourcesInTx(tx, reader.id, { serverId })))
                .toMatchObject({ ok: true, sources: expect.arrayContaining([
                    expect.objectContaining({ id: ownSource.id, attachments: [expect.objectContaining(publishedAttachment)] }),
                ]) });
            expect(await inTx(tx => readProjectSourceInTx(tx, reader.id, { serverId, sourceId: ownSource.id })))
                .toMatchObject({ ok: true, source: { attachments: [publishedAttachment] } });
            expect(await inTx(tx => readArtifactHeaderForCallerInTx(tx, selected)))
                .toMatchObject({ ok: true, artifact: { access: 'view' } });
            expect(bodyReads).toEqual([]);
            expect(await inTx(tx => readArtifactForCallerInTx(tx, selected)))
                .toMatchObject({ ok: true, artifact: { id: artifact.id, body: artifact.body } });
            expect(bodyReads).toEqual([artifact.id]);
        } finally {
            stop();
        }
        expect(await inTx(tx => readArtifactHeaderForCallerInTx(tx, { ...selected, projectSourceId: row.id })))
            .toEqual({ ok: false, error: 'artifact_not_found' });
        expect(await inTx(tx => readArtifactHeaderForCallerInTx(tx, { actorAccountId: reader.id, artifactId: artifact.id })))
            .toEqual({ ok: false, error: 'artifact_not_found' });
    });
    it('returns the stale setup refusal after the linked Artifact body advances', async () => {
        const publisher = await account();
        const row = await source(publisher.id);
        const artifactId = crypto.randomUUID();
        const artifactPath = `/v1/artifacts/${artifactId}`;
        const header = encodePlainArtifactStoredContent({ kind: PROJECT_SETUP_ARTIFACT_KIND_V1, title: 'Setup' });
        const body = (name: string) => encodePlainArtifactStoredContent({ body: JSON.stringify(ProjectSharedSetupV1Schema.parse({
            kind: PROJECT_SETUP_ARTIFACT_KIND_V1,
            manifest: { version: 1, environmentVariables: [{ name, kind: 'secret', required: true }] },
        })) });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const headers = { 'x-test-user-id': publisher.id };
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers, payload: {
                id: artifactId, kind: PROJECT_SETUP_ARTIFACT_STORED_KIND_V1, header, body: body('ORIGINAL'),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            } });
            expect(created.statusCode).toBe(200);
            const { headerVersion, bodyVersion } = created.json();
            const published = await inTx(tx => updateProjectSourceInTx(tx, publisher.id, { serverId,
                sourceId: row.id, expectedRevision: row.revision, patch: { attachment: { kind: 'attach', attachment: {
                    purpose: 'setup', ref: { kind: 'doc', artifactId }, contentRevision: { headerVersion, bodyVersion },
                } } } }));
            expect(published.ok).toBe(true);
            const linkedRead = () => app.inject({ method: 'GET', url: `${artifactPath}?projectSourceId=${row.id}`, headers });
            expect((await linkedRead()).statusCode).toBe(200);

            const updated = await app.inject({ method: 'POST', url: artifactPath, headers, payload: {
                body: body('UPDATED'), expectedBodyVersion: bodyVersion,
            } });
            expect(updated.json()).toMatchObject({ success: true, bodyVersion: bodyVersion + 1 });
            const ordinaryRead = await app.inject({ method: 'GET', url: artifactPath, headers });
            expect(ordinaryRead.statusCode).toBe(200);
            expect(ordinaryRead.json()).toMatchObject({ bodyVersion: bodyVersion + 1 });
            const stale = await linkedRead();
            expect(stale.statusCode).toBe(409);
            expect(stale.json()).toEqual({ error: 'project_setup_review_unavailable' });
        });
    });
    it('renders the Home setup link on a Source read only when the Source carries a setup', async () => {
        const publisher = await account();
        const own = await source(publisher.id);
        const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: publisher.id,
            kind: PROJECT_SETUP_ARTIFACT_STORED_KIND_V1,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'project_setup.v1', title: 'Setup' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify({ kind: 'project_setup.v1', manifest: { version: 1 } }) })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), headerVersion: 1, bodyVersion: 1 } });
        const target = { applicationOrigin: 'https://app.example.test/', homeTarget: '{"kind":"descriptor"}' };
        let linkTarget: { applicationOrigin: string | null; homeTarget: string | null } = target;
        await withAuthenticatedTestApp(app => projectSourceRoutes(app, { resolveSetupLinkTarget: async () => linkTarget }), async app => {
            const headers = { 'x-test-user-id': publisher.id };
            const read = () => app.inject({ method: 'GET', url: `/v1/projects/sources/${own.id}?serverId=home`, headers });
            expect((await read()).json()).not.toHaveProperty('setupLink');
            const attached = await inTx(tx => updateProjectSourceInTx(tx, publisher.id, { serverId, sourceId: own.id, expectedRevision: own.revision,
                patch: { attachment: { kind: 'attach', attachment: { purpose: 'setup', ref: { kind: 'doc', artifactId: artifact.id },
                    contentRevision: { headerVersion: 1, bodyVersion: 1 } } } } }));
            expect(attached).toMatchObject({ ok: true });
            expect((await read()).json()).toMatchObject({ ok: true, setupLink: buildProjectSourceSetupUrlV1({ sourceId: own.id,
                homeTarget: target.homeTarget, applicationOrigin: target.applicationOrigin }) });
            linkTarget = { applicationOrigin: null, homeTarget: null };
            expect((await read()).json()).toMatchObject({ ok: true, setupLink: null });
        });
    });
    it('carries Team sign-in from Artifact reads and recipient preparation to the Source and Link', async () => {
        vi.stubEnv('HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED', '1');
        const publisher = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const [owner, reader] = await Promise.all([account(), db.account.create({ data: {
            publicKey: crypto.randomUUID(), encryptionMode: 'e2ee',
        } })]);
        const team = await db.team.create({ data: { name: 'Restricted Source readers', memberships: { create: [
            { accountId: owner.id, role: 'owner' }, { accountId: publisher.id, role: 'admin' }, { accountId: reader.id, role: 'member' },
        ] } } });
        const teamSource = await inTx(tx => createProjectSourceInTx(tx, owner.id, { serverId, requestKey: crypto.randomUUID(),
            name: 'Team repository', repository, owner: { kind: 'team', teamId: team.id }, audience: [] }));
        if (!teamSource.ok) throw new Error(teamSource.error);
        const linkSource = await source(owner.id);
        const plainDocument = (kind: string) => db.artifact.create({ data: {
            id: crypto.randomUUID(), accountId: owner.id, kind, headerVersion: 1, bodyVersion: 1,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({
                kind: kind === PROJECT_SETUP_ARTIFACT_STORED_KIND_V1 ? PROJECT_SETUP_ARTIFACT_KIND_V1 : kind, title: 'Private document',
            })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(
                kind === PROJECT_SETUP_ARTIFACT_STORED_KIND_V1 ? { kind: PROJECT_SETUP_ARTIFACT_KIND_V1, manifest: { version: 1 } } : {},
            ) })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        } });
        const setup = await plainDocument(PROJECT_SETUP_ARTIFACT_STORED_KIND_V1);
        const attached = await inTx(tx => updateProjectSourceInTx(tx, owner.id, {
            serverId, sourceId: teamSource.source.id, expectedRevision: teamSource.source.revision,
            patch: { attachment: { kind: 'attach', attachment: { purpose: 'setup', ref: { kind: 'doc', artifactId: setup.id },
                contentRevision: { headerVersion: 1, bodyVersion: 1 } } } },
        }));
        expect(attached).toMatchObject({ ok: true });
        const environmentContent = await plainDocument(DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1);
        const environment = await db.deploymentEnvironment.create({ data: {
            projectSourceId: linkSource.id, createdByAccountId: owner.id, protection: 'nonProduction', purpose: 'standard',
            deployerMode: 'members', referencedSavedSecretRevisions: [], contentArtifactId: environmentContent.id, contentHeaderVersion: 1, contentBodyVersion: 1,
        } });
        const linkContent = await plainDocument(DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1);
        const link = await db.deploymentTargetLink.create({ data: {
            environmentId: environment.id, createdByAccountId: owner.id, role: 'runtime', sourceKind: 'host',
            hostTargetId: 'target', targetKind: 'ownServer', state: 'configured',
            contentArtifactId: linkContent.id, contentHeaderVersion: 1, contentBodyVersion: 1,
        } });
        await db.artifactGrant.create({ data: { artifactId: linkContent.id, principalKind: 'team', teamId: team.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        const receipt = await plainDocument(DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1);
        await db.deployment.create({ data: {
            environmentId: environment.id, targetLinkId: link.id, operation: 'deploy', state: 'succeeded',
            requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(), requestedByAccountId: owner.id,
            settledAt: new Date(), contentArtifactId: receipt.id, contentHeaderVersion: 1, contentBodyVersion: 1,
        } });
        const draft = await db.artifact.create({ data: {
            id: crypto.randomUUID(), accountId: publisher.id, kind: PROJECT_SETUP_ARTIFACT_STORED_KIND_V1,
            header: new Uint8Array([1]), body: new Uint8Array([2]), headerVersion: 1, bodyVersion: 1,
            dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy',
                dataKey: tweetnacl.randomBytes(32), recipientPublicKey: publisher.contentPublicKey!, randomBytes: tweetnacl.randomBytes })),
        } });
        const evidence = [{ kind: 'home_method', methodId: 'key_challenge' }] as const;
        await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: {
            v: 1, mode: 'restricted', accepted: [...evidence],
        } } });
        const { readArtifactHeaderForCallerInTx, readArtifactRecipientCensusInTx } = await import('@/app/artifacts/artifactAccessService');
        for (const authenticationEvidence of [[], evidence]) {
            const authentication = { env: process.env, authority: 'present_user' as const, authenticationEvidence };
            const setupResult = await inTx(tx => readArtifactHeaderForCallerInTx(tx, {
                actorAccountId: reader.id, artifactId: setup.id, projectSourceId: teamSource.source.id, authentication,
            }));
            const receiptResult = await inTx(tx => readArtifactHeaderForCallerInTx(tx, { actorAccountId: reader.id, artifactId: receipt.id, authentication }));
            const census = await inTx(tx => readArtifactRecipientCensusInTx(tx, {
                actorAccountId: publisher.id, artifactId: draft.id, projectSourceId: teamSource.source.id,
                projectSourcePatch: { audience: [] }, authentication,
            }));
            expect([setupResult.ok, receiptResult.ok, census.ok]).toEqual(Array(3).fill(evidence === authenticationEvidence));
        }
    });
    it('wraps Source setup keys only for admitted readers, never an outside-Group Team admin', async () => {
        const [publisher, administrator, member] = await Promise.all([0, 1, 2].map(() =>
            db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } })));
        const team = await db.team.create({ data: { name: 'Recipient census' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: publisher.id, role: 'owner' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: administrator.id, role: 'admin' } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'member' } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Setup readers') } });
        await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id, nativeContribution: true } });
        const row = await source(publisher.id, [{ principal: { kind: 'group', teamId: team.id, groupId: group.id }, level: 'view' }]);
        const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: publisher.id,
            kind: PROJECT_SETUP_ARTIFACT_STORED_KIND_V1, header: new Uint8Array([1]), body: new Uint8Array([2]),
            dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: tweetnacl.randomBytes(32),
                recipientPublicKey: publisher.contentPublicKey!, randomBytes: tweetnacl.randomBytes })),
            headerVersion: 1, bodyVersion: 1 } });
        const { readArtifactRecipientCensusInTx } = await import('@/app/artifacts/artifactAccessService');
        const census = await inTx(tx => readArtifactRecipientCensusInTx(tx, { actorAccountId: publisher.id, artifactId: artifact.id, projectSourceId: row.id }));
        if (!census.ok) throw new Error(census.error);
        const recipients = census.value.recipients.map(value => value.recipientAccountId);
        expect(recipients).toContain(member.id);
        expect(recipients).not.toContain(administrator.id);
    });
    it('prepares setup recipients before attachment without grants and keeps E2EE reads key-bound', async () => {
        const publisher = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const { accountId: recipientId } = await createRotatedE2eeAccount();
        const { accountId: laterId } = await createRotatedE2eeAccount();
        await makeShareEligibleForTest(publisher.id, recipientId);
        await makeShareEligibleForTest(publisher.id, laterId);
        const row = await source(publisher.id);
        const shared = await inTx(tx => updateProjectSourceInTx(tx, publisher.id, { serverId, sourceId: row.id,
            expectedRevision: row.revision, patch: { audience: [{ principal: { kind: 'account', accountId: recipientId }, level: 'view' }] } }));
        if (!shared.ok) throw new Error(shared.error);
        const dataKey = tweetnacl.randomBytes(32);
        const wrap = (publicKey: Uint8Array) => new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey,
            recipientPublicKey: publicKey, randomBytes: tweetnacl.randomBytes }));
        const ownerKey = wrap(publisher.contentPublicKey!);
        const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: publisher.id,
            kind: PROJECT_SETUP_ARTIFACT_STORED_KIND_V1, header: new Uint8Array([1]), body: new Uint8Array([2]),
            dataEncryptionKey: ownerKey, headerVersion: 1, bodyVersion: 1 } });
        const { readArtifactRecipientCensusInTx, commitArtifactRecipientKeyEnvelopesInTx, readArtifactForCallerInTx } =
            await import('@/app/artifacts/artifactAccessService');
        const preparing = { actorAccountId: publisher.id, artifactId: artifact.id, projectSourceId: row.id };
        const census = await inTx(tx => readArtifactRecipientCensusInTx(tx, preparing));
        if (!census.ok) throw new Error(census.error);
        const reader = census.value.recipients.find(value => value.recipientAccountId === recipientId);
        expect(reader).toMatchObject({ encryptedDataKey: null });
        const proposedPatch = { audience: [{ principal: { kind: 'account' as const, accountId: laterId }, level: 'view' as const }] };
        expect(await inTx(tx => readArtifactRecipientCensusInTx(tx, { ...preparing, projectSourcePatch: proposedPatch })))
            .toMatchObject({ ok: true, value: { recipients: expect.arrayContaining([expect.objectContaining({ recipientAccountId: laterId })]) } });
        if (!reader?.contentPublicKeyFingerprint) throw new Error('Missing recipient binding');
        const recipientKeyEnvelopes = await sealResourceRecipientKeyEnvelopesV1({
            recipients: [reader], actor: { accountId: publisher.id }, admits: () => true, dataKey, purpose: 'artifact', homeId: await getOrCreateServerIdentityId(),
            randomBytes: tweetnacl.randomBytes,
        });
        expect(recipientKeyEnvelopes).toMatchObject([{
            recipientAccountId: recipientId,
            recipientContentPublicKeyFingerprint: reader.contentPublicKeyFingerprint,
        }]);
        const selected = { actorAccountId: recipientId, artifactId: artifact.id, projectSourceId: row.id };
        expect(await inTx(tx => readArtifactForCallerInTx(tx, selected))).toEqual({ ok: false, error: 'artifact_not_found' });
        const committed = await inTx(tx => commitArtifactRecipientKeyEnvelopesInTx(tx, { ...preparing,
            expectedDataEncryptionKey: privacyKit.encodeBase64(ownerKey), recipientKeyEnvelopes }));
        expect(committed).toMatchObject({ ok: true, value: { appliedRecipientAccountIds: [recipientId], skippedRecipientAccountIds: [] } });
        const attachment = { purpose: 'setup', ref: { kind: 'doc', artifactId: artifact.id }, contentRevision: { headerVersion: 1, bodyVersion: 1 } };
        const attached = await inTx(tx => updateProjectSourceInTx(tx, publisher.id, { serverId, sourceId: row.id,
            expectedRevision: shared.source.revision, patch: { attachment: { kind: 'attach', attachment } } }));
        expect(attached.ok).toBe(true);
        expect(await inTx(tx => readArtifactForCallerInTx(tx, selected))).toMatchObject({ ok: true, artifact: { access: 'view' } });
        expect(await inTx(tx => readArtifactRecipientCensusInTx(tx, { ...selected, projectSourcePatch: proposedPatch })))
            .toEqual({ ok: false, error: 'artifact_access_forbidden' });
        const team = await db.team.create({ data: { name: 'Setup audience' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: publisher.id, role: 'owner' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: recipientId, role: 'member' } });
        const teamPatch = { owner: { kind: 'team' as const, teamId: team.id }, audience: [] };
        expect(await inTx(tx => readArtifactRecipientCensusInTx(tx, { ...preparing, projectSourcePatch: teamPatch })))
            .toMatchObject({ ok: true, value: { recipients: expect.arrayContaining([expect.objectContaining({ recipientAccountId: recipientId })]) } });
        const moved = await inTx(tx => updateProjectSourceInTx(tx, publisher.id, { serverId, sourceId: row.id,
            expectedRevision: attached.ok ? attached.source.revision : 0, patch: teamPatch }));
        if (!moved.ok) throw new Error(moved.error);
        expect(await inTx(tx => readArtifactForCallerInTx(tx, selected))).toMatchObject({ ok: true, artifact: { access: 'view' } });
        expect(await db.artifactGrant.count({ where: { artifactId: artifact.id } })).toBe(0);
        await db.artifact.update({ where: { id: artifact.id }, data: { bodyVersion: 2 } });
        expect(await inTx(tx => readArtifactForCallerInTx(tx, selected))).toMatchObject({ ok: false, error: 'artifact_content_unavailable' });
        await db.artifact.update({ where: { id: artifact.id }, data: { bodyVersion: 1 } });
        await db.artifactKeyEnvelope.deleteMany({ where: { artifactId: artifact.id } });
        expect(await inTx(tx => readArtifactForCallerInTx(tx, selected))).toMatchObject({ ok: false, error: 'artifact_content_unavailable' });
        const detached = await inTx(tx => updateProjectSourceInTx(tx, publisher.id, { serverId, sourceId: row.id,
            expectedRevision: moved.source.revision,
            patch: { attachment: { kind: 'detach', purpose: 'setup', ref: attachment.ref } } }));
        expect(detached.ok).toBe(true);
        expect(await inTx(tx => readArtifactForCallerInTx(tx, selected))).toEqual({ ok: false, error: 'artifact_not_found' });
    });
    it('opens the sealed collector grant only to the Source recipient after the grant commits', async () => {
        const granter = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const [{ accountId: requester }, { accountId: outsider }] = await Promise.all([createRotatedE2eeAccount(), createRotatedE2eeAccount()]);
        await makeShareEligibleForTest(granter.id, requester);
        const row = await source(granter.id);
        const dataKey = tweetnacl.randomBytes(32);
        const ownerKey = new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey,
            recipientPublicKey: granter.contentPublicKey!, randomBytes: tweetnacl.randomBytes }));
        const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: granter.id,
            kind: encodeArtifactKindV1({ kind: 'other', kindHint: 'source-telemetry-collector-pins.v1' }),
            header: new Uint8Array([1]), body: new Uint8Array([2]), dataEncryptionKey: ownerKey, headerVersion: 1, bodyVersion: 1 } });
        const { readArtifactRecipientCensusInTx, commitArtifactRecipientKeyEnvelopesInTx, readArtifactForCallerInTx } =
            await import('@/app/artifacts/artifactAccessService');
        const target = { artifactId: artifact.id, projectSourceId: row.id };
        const read = (actorAccountId: string) => inTx(tx => readArtifactForCallerInTx(tx, { ...target, actorAccountId }));
        const projectSourcePatch = { audience: [{ principal: { kind: 'account' as const, accountId: requester }, level: 'view' as const }] };
        const preparation = { ...target, actorAccountId: granter.id, projectSourcePatch };
        const census = await inTx(tx => readArtifactRecipientCensusInTx(tx, preparation));
        expect(census).toMatchObject({ ok: true, value: { recipients: expect.arrayContaining([expect.objectContaining({ recipientAccountId: requester })]) } });
        if (!census.ok) throw new Error(census.error);
        const reader = census.value.recipients.find(recipient => recipient.recipientAccountId === requester)!;
        const recipientKeyEnvelopes = await sealResourceRecipientKeyEnvelopesV1({
            recipients: [reader], actor: { accountId: granter.id }, admits: () => true, dataKey, purpose: 'artifact', homeId: await getOrCreateServerIdentityId(),
            randomBytes: tweetnacl.randomBytes,
        });
        expect(await inTx(tx => commitArtifactRecipientKeyEnvelopesInTx(tx, { ...preparation,
            expectedDataEncryptionKey: privacyKit.encodeBase64(ownerKey), recipientKeyEnvelopes })))
            .toMatchObject({ ok: true, value: { appliedRecipientAccountIds: [requester] } });
        await expect(read(requester)).resolves.toEqual({ ok: false, error: 'artifact_not_found' });
        const saved = await inTx(tx => updateProjectSourceInTx(tx, granter.id, { serverId, sourceId: row.id, expectedRevision: row.revision,
            patch: { ...projectSourcePatch, telemetryCollectorGrant: { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 } } }));
        expect(saved.ok).toBe(true);
        await expect(read(requester)).resolves.toMatchObject({ ok: true, artifact: { access: 'view', encryptionMode: 'e2ee' } });
        await expect(read(outsider)).resolves.toEqual({ ok: false, error: 'artifact_not_found' });
    });

    it('reads stored nested extras canonically and drops them on write; malformed required fields refuse', async () => {
        const owner = await account(); const row = await source(owner.id);
        await db.projectSource.update({ where: { id: row.id }, data: { repository: { ...repository, repository: { ...repository.repository, future: true } } } });
        expect(await inTx(tx => readProjectSourceInTx(tx, owner.id, { serverId, sourceId: row.id }))).toMatchObject({ ok: true, source: { repository } });
        const updated = await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: row.id, expectedRevision: row.revision, patch: { name: 'Canonical' } }));
        expect(updated.ok).toBe(true);
        expect((await db.projectSource.findUniqueOrThrow({ where: { id: row.id } })).repository).toEqual(repository);
        await db.projectSource.update({ where: { id: row.id }, data: { repository: { ...repository, repository: { ...repository.repository, nameWithOwner: null } } } });
        expect(await inTx(tx => readProjectSourceInTx(tx, owner.id, { serverId, sourceId: row.id }))).toEqual({ ok: false, error: 'source_invalid' });
        expect(await inTx(tx => listProjectSourcesInTx(tx, owner.id, { serverId }))).toEqual({ ok: false, error: 'source_invalid' });
        const outsider = await account();
        expect(await inTx(tx => listProjectSourcesInTx(tx, outsider.id, { serverId }))).toMatchObject({ ok: true, sources: [], coverage: { complete: true } });
    });
    it('admits new context attachments only as system_append while retained placements remain editable', async () => {
        const owner = await account(); const row = await source(owner.id);
        const document = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'prompt_doc.v2', v: 2 })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ value: 'context' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), headerVersion: 1, bodyVersion: 1 } });
        const entry = { id: 'context-one', ref: { kind: 'doc', artifactId: document.id }, enabled: true, placement: 'composer_insert' };
        const entryTwo = { ...entry, id: 'context-two', placement: 'system_append', required: true };
        const recipient = await account();
        const dashboardDocument = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'widget-area-layout.v1', v: 1 })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ value: 'dashboard' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), headerVersion: 1, bodyVersion: 1 } });
        const dashboard = { purpose: 'dashboard', ref: { kind: 'doc', artifactId: dashboardDocument.id } };
        await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: dashboardDocument.id, accountId: recipient.id, accessLevel: 'view', createdByAccountId: owner.id } });
        expect(await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: row.id, expectedRevision: row.revision,
            patch: { attachment: { kind: 'attach', attachment: { purpose: 'context', entry } } } }))).toEqual({ ok: false, error: 'source_invalid' });
        await db.projectSource.update({ where: { id: row.id }, data: {
            audience: [{ principal: { kind: 'account', accountId: recipient.id }, level: 'view' }],
            attachments: [{ purpose: 'context', entry }, dashboard, { purpose: 'context', entry: entryTwo }],
        } });
        const budgeted = await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: row.id, expectedRevision: row.revision,
            patch: { attachment: { kind: 'budget', attachmentId: entry.id, maxChars: 200 } } }));
        expect(budgeted.ok).toBe(true); if (!budgeted.ok) return;
        expect(budgeted.source.attachments).toEqual([{ purpose: 'context', entry: { ...entry, maxChars: 200 } }, dashboard, { purpose: 'context', entry: entryTwo }]);
        const reordered = await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: row.id, expectedRevision: budgeted.source.revision,
            patch: { attachment: { kind: 'reorder', attachmentId: entryTwo.id, beforeId: entry.id } } }));
        expect(reordered.ok).toBe(true); if (!reordered.ok) return;
        expect(reordered.source.attachments).toEqual([{ purpose: 'context', entry: entryTwo }, { purpose: 'context', entry: { ...entry, maxChars: 200 } }, dashboard]);
        const cleared = await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: row.id, expectedRevision: reordered.source.revision,
            patch: { attachment: { kind: 'budget', attachmentId: entry.id, maxChars: null } } }));
        expect(cleared.ok).toBe(true); if (!cleared.ok) return;
        expect(cleared.source.attachments).toEqual([{ purpose: 'context', entry: entryTwo }, { purpose: 'context', entry }, dashboard]);
        const toggleInput = { serverId, sourceId: row.id, expectedRevision: cleared.source.revision,
            patch: { attachment: { kind: 'set_enabled', attachmentId: entry.id, enabled: false } } };
        expect(await inTx(tx => updateProjectSourceInTx(tx, recipient.id, toggleInput))).toEqual({ ok: false, error: 'source_access_denied' });
        const disabled = await inTx(tx => updateProjectSourceInTx(tx, owner.id, toggleInput));
        expect(disabled).toMatchObject({ ok: true, source: { attachments: [{ purpose: 'context', entry: entryTwo },
            { purpose: 'context', entry: { ...entry, enabled: false } }, dashboard] } });
        if (!disabled.ok) return;
        expect(await inTx(tx => updateProjectSourceInTx(tx, owner.id, toggleInput))).toMatchObject({ ok: false, error: 'source_conflict', current: { revision: disabled.source.revision } });
        const detached = await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: row.id, expectedRevision: disabled.source.revision,
            patch: { attachment: { kind: 'detach', purpose: 'context', attachmentId: entry.id } } }));
        expect(detached.ok).toBe(true); if (!detached.ok) return;
        expect(detached.source.attachments).toEqual([{ purpose: 'context', entry: entryTwo }, dashboard]);
        const added = await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: row.id, expectedRevision: detached.source.revision,
            patch: { attachment: { kind: 'attach', attachment: { purpose: 'context', entry: { ...entryTwo, id: 'context-three' } } } } }));
        expect(added.ok).toBe(true); if (!added.ok) return;
        expect(added.source.attachments).toEqual([{ purpose: 'context', entry: entryTwo }, dashboard, { purpose: 'context', entry: { ...entryTwo, id: 'context-three' } }]);
        expect((await db.artifact.findUniqueOrThrow({ where: { id: document.id } })).body).toEqual(document.body);
        expect((await db.artifact.findUniqueOrThrow({ where: { id: dashboardDocument.id } })).body).toEqual(dashboardDocument.body);
        expect(await db.artifactGrant.count({ where: { principalKind: 'account', artifactId: dashboardDocument.id, accountId: recipient.id, accessLevel: 'view' } })).toBe(1);
        const unreadable = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: (await account()).id,
            header: document.header, body: document.body, dataEncryptionKey: document.dataEncryptionKey } });
        expect(await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: row.id, expectedRevision: added.source.revision,
            patch: { attachment: { kind: 'attach', attachment: { purpose: 'context', entry: { ...entry, id: 'new', placement: 'system_append', ref: { kind: 'doc', artifactId: unreadable.id } } } } } }))).toEqual({ ok: false, error: 'artifact_unavailable' });
    });
});
