import { readFile } from 'node:fs/promises';
import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, getDbProviderFromEnv, initDbMysql, initDbPostgres } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { listTeamsForActorInTx } from '@/app/teams/queries';
import { createProjectSourceInTx, readProjectSourceInTx, updateProjectSourceInTx, listProjectSourcesInTx } from './projectSourceService';
import { runPostgresMigrationDeploy } from '../../../../scripts/migrate.full.deploy';
import { runMysqlMigrationDeployMain } from '../../../../scripts/migrate.mysql.deploy';

const provider = getDbProviderFromEnv(process.env, 'postgres');
const repository = { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
    repository: { nameWithOwner: 'acme/retained', cloneUrl: 'https://github.com/acme/retained.git' }, protocol: 'https' };

describe.skipIf(provider !== 'postgres' && provider !== 'mysql')('Source owner provider storage', () => {
    let connected = false;
    beforeAll(async () => {
        const testUrl = provider === 'mysql' ? process.env.HAPPIER_TEST_MYSQL_DATABASE_URL : process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        if (!process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID || !testUrl || process.env.DATABASE_URL !== testUrl) {
            throw new Error('Run with the disposable provider DB-contract harness');
        }
        if (provider === 'mysql') await initDbMysql();
        else initDbPostgres();
        await db.$connect();
        connected = true;
    });
    afterAll(async () => { if (connected) await db.$disconnect(); });

    it.skipIf(provider !== 'postgres')('uses one native Source presence statement for PostgreSQL directory pages of 1, 11 and 100 Teams', async () => {
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const teams = Array.from({ length: 100 }, (_, index) => ({
            id: crypto.randomUUID(), name: `Directory ${String(index).padStart(3, '0')}`,
        }));
        await db.team.createMany({ data: teams });
        await db.teamMembership.createMany({ data: teams.map(({ id }) => ({
            accountId: viewer.id, teamId: id, role: 'member' as const,
        })) });
        const source = await db.projectSource.create({ data: {
            name: 'Visible directory Source', createdByAccountId: viewer.id,
            owner: { kind: 'team', teamId: teams[0]!.id }, attachments: [], audience: [], repository,
        } });
        try {
            for (const limit of [1, 11, 100]) {
                const bindings: number[] = [];
                const page = await inTx(tx => listTeamsForActorInTx(new Proxy(tx, { get(target, property, receiver) {
                    const value = Reflect.get(target, property, receiver);
                    if (property === '$queryRaw' && typeof value === 'function') return (...args: unknown[]) => {
                        const statement = args[0] as Prisma.Sql;
                        if (statement.sql?.includes('ProjectSource')) bindings.push(statement.values.length);
                        return Reflect.apply(value, target, args);
                    };
                    return typeof value === 'function' ? value.bind(target) : value;
                } }), { actorAccountId: viewer.id, v: 1, scope: 'member', archived: 'active', limit }));
                if (!page.ok) throw new Error(page.error);
                expect(page.page.items).toHaveLength(limit);
                expect(page.page.items.filter(row => row.hasSetup).map(row => row.id)).toEqual([teams[0]!.id]);
                expect(bindings).toHaveLength(1);
                console.info('hasSetup PostgreSQL', { teams: limit, bindings });
            }
        } finally {
            await db.projectSource.delete({ where: { id: source.id } });
            await db.team.deleteMany({ where: { id: { in: teams.map(({ id }) => id) } } });
        }
    });

    it('projects one shared Source onto both Teams while hiding a Group the viewer cannot read', async () => {
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const author = await db.account.create({ data: { encryptionMode: 'plain' } });
        const [owner, direct, groupOnly] = await Promise.all(['Source owner', 'Direct grant', 'Group only']
            .map(name => db.team.create({ data: { name } })));
        await db.teamMembership.createMany({ data: [owner, direct, groupOnly]
            .map(team => ({ accountId: viewer.id, teamId: team.id, role: 'member' as const })) });
        const hidden = await db.teamGroup.create({ data: { name: 'Other Group', teamId: groupOnly.id } });
        const source = await db.projectSource.create({ data: { name: 'Shared Source', createdByAccountId: author.id,
            owner: { kind: 'team', teamId: owner.id }, attachments: [], audience: [
                { principal: { kind: 'team', teamId: direct.id }, level: 'view' },
                { principal: { kind: 'group', teamId: groupOnly.id, groupId: hidden.id }, level: 'view' },
            ] } });

        try {
            const page = await inTx(tx => listTeamsForActorInTx(tx, {
                actorAccountId: viewer.id, v: 1, scope: 'member', archived: 'active',
            }));
            if (!page.ok) throw new Error(page.error);
            expect(Object.fromEntries(page.page.items.map(({ id, hasSetup }) => [id, hasSetup])))
                .toEqual({ [owner.id]: true, [direct.id]: true, [groupOnly.id]: false });
        } finally {
            await db.projectSource.delete({ where: { id: source.id } });
        }
    });

    it('creates, attaches and clears a repository with real SQL null, then preserves rows across two canonical deploys', async () => {
        const creator = await db.account.create({ data: { encryptionMode: 'plain' } });
        const input = { serverId: 'home', requestKey: crypto.randomUUID(), name: 'Stored provider app' };
        const created = await inTx(tx => createProjectSourceInTx(tx, creator.id, input));
        expect(created).toMatchObject({ ok: true });
        if (!created.ok) throw new Error(created.error);
        expect(created.source).not.toHaveProperty('repository');
        const quote = (name: string) => provider === 'mysql' ? `\`${name}\`` : `"${name}"`;
        const assertSqlNull = async () => {
            const rows = await db.$queryRawUnsafe<Array<{ absent: number | bigint }>>(
                `SELECT COUNT(*) AS ${quote('absent')} FROM ${quote('ProjectSource')} WHERE ${quote('id')} = ${provider === 'mysql' ? '?' : '$1'} AND ${quote('repository')} IS NULL`, created.source.id);
            expect(Number(rows[0]?.absent)).toBe(1);
        };
        await assertSqlNull();
        expect(await inTx(tx => listProjectSourcesInTx(tx, creator.id, { serverId: 'home', query: input.name })))
            .toMatchObject({ ok: true, sources: [{ id: created.source.id }] });
        const attached = await inTx(tx => updateProjectSourceInTx(tx, creator.id, { serverId: 'home', sourceId: created.source.id,
            expectedRevision: created.source.revision, patch: { repository } }));
        expect(attached).toMatchObject({ ok: true, source: { repository } });
        if (!attached.ok) throw new Error(attached.error);
        const cleared = await inTx(tx => updateProjectSourceInTx(tx, creator.id, { serverId: 'home', sourceId: created.source.id,
            expectedRevision: attached.source.revision, patch: { repository: null } }));
        expect(cleared).toMatchObject({ ok: true, source: { revision: attached.source.revision + 1 } });
        if (!cleared.ok) throw new Error(cleared.error);
        expect(cleared.source).not.toHaveProperty('repository');
        await assertSqlNull();
        expect(await inTx(tx => createProjectSourceInTx(tx, creator.id, input))).toEqual(cleared);
        expect(await inTx(tx => updateProjectSourceInTx(tx, creator.id, { serverId: 'home', sourceId: created.source.id,
            expectedRevision: attached.source.revision, patch: { repository } })))
            .toMatchObject({ ok: false, error: 'source_conflict' });
        const count = await db.projectSource.count();
        for (let pass = 0; pass < 2; pass++) {
            if (provider === 'mysql') await runMysqlMigrationDeployMain();
            else await runPostgresMigrationDeploy(process.env);
        }
        expect(await db.projectSource.count()).toBe(count);
        expect(await inTx(tx => readProjectSourceInTx(tx, creator.id, { serverId: 'home', sourceId: created.source.id }))).toEqual(cleared);
        await assertSqlNull();
        await db.projectSource.delete({ where: { id: created.source.id } });
    });

    it('backfills ownership and widens repository storage and erases migrated and new personal Sources while retaining Team Sources', async () => {
        const creator = await db.account.create({ data: { encryptionMode: 'plain' } });
        const retained = await db.projectSource.create({ data: { createdByAccountId: creator.id,
            owner: { kind: 'account', accountId: creator.id }, name: 'Retained repository', repository, audience: [], attachments: [] } });
        const retiringCreator = await db.account.create({ data: { encryptionMode: 'plain' } });
        const migratedSource = await db.projectSource.create({ data: {
            createdByAccountId: retiringCreator.id, name: 'Existing personal Source',
            owner: { kind: 'account', accountId: retiringCreator.id },
            repository, audience: [], attachments: [],
        } });
        // The harness owns a disposable worker database. Removing only the new
        // column recreates the actual prior Source schema for the forward SQL.
        const quote = (name: string) => provider === 'mysql' ? `\`${name}\`` : `"${name}"`;
        await db.$executeRawUnsafe(`ALTER TABLE ${quote('ProjectSource')} DROP COLUMN ${quote('owner')}`);
        const sql = await readFile(new URL(`../../../../prisma/${provider === 'mysql' ? 'mysql/' : ''}migrations/20261027103000_add_project_source_owner/migration.sql`, import.meta.url), 'utf8');
        for (const statement of sql.split(';').map(value => value.trim()).filter(Boolean)) await db.$executeRawUnsafe(statement);
        const stored = await db.projectSource.findUniqueOrThrow({ where: { id: retained.id } });
        expect(stored).toMatchObject({ owner: { kind: 'account', accountId: creator.id }, repository,
            audience: [], revision: retained.revision, createdByAccountId: creator.id });
        expect(await inTx(tx => readProjectSourceInTx(tx, creator.id, { serverId: 'home', sourceId: retained.id })))
            .toMatchObject({ ok: true, source: { owner: stored.owner, repository } });
        const team = await db.team.create({ data: { name: 'Retained Team owner' } });
        await db.projectSource.create({ data: { createdByAccountId: creator.id, name: 'Retained Team Source', repository,
            owner: { kind: 'team', teamId: team.id }, audience: [], attachments: [] } });
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: creator.id, metadata: '{}' } });
        const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: creator.id,
            header: new Uint8Array([1]), body: new Uint8Array([2]), dataEncryptionKey: new Uint8Array([3]) } });
        const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: retained.id, createdByAccountId: creator.id,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: machine.id,
            contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 } });
        const defaults = await db.projectDeploymentDefaults.create({ data: { projectSourceId: retained.id } });
        const before = await db.projectSource.findMany({ orderBy: { id: 'asc' } });
        expect(await db.projectSource.count()).toBe(before.length);
        await db.$executeRawUnsafe(provider === 'mysql'
            ? 'ALTER TABLE `ProjectSource` MODIFY COLUMN `repository` JSON NOT NULL'
            : 'ALTER TABLE "ProjectSource" ALTER COLUMN "repository" SET NOT NULL');
        const nullableSql = await readFile(new URL(`../../../../prisma/${provider === 'mysql' ? 'mysql/' : ''}migrations/20261027122000_project_source_optional_repository/migration.sql`, import.meta.url), 'utf8');
        for (const statement of nullableSql.split(';').map(value => value.trim()).filter(Boolean)) await db.$executeRawUnsafe(statement);
        expect(await db.projectSource.count()).toBe(before.length);
        expect(await db.projectSource.findMany({ orderBy: { id: 'asc' } })).toEqual(before);
        expect(await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environment.id } })).toEqual(environment);
        expect(await db.projectDeploymentDefaults.findUniqueOrThrow({ where: { projectSourceId: defaults.projectSourceId } })).toEqual(defaults);
        expect(await db.deploymentEnvironment.count({ where: { projectSourceId: retained.id } })).toBe(1);
        expect(await db.projectDeploymentDefaults.count({ where: { projectSourceId: retained.id } })).toBe(1);

        expect(await db.projectSource.findUnique({ where: { id: migratedSource.id }, select: { owner: true } }))
            .toEqual({ owner: { kind: 'account', accountId: retiringCreator.id } });
        const administrator = await db.account.create({ data: { encryptionMode: 'plain' } });
        const survivingTeam = await db.team.create({ data: { name: 'Source continuity' } });
        await db.teamMembership.createMany({ data: [
            { teamId: survivingTeam.id, accountId: retiringCreator.id, role: 'admin' },
            { teamId: survivingTeam.id, accountId: administrator.id, role: 'owner' },
        ] });
        const create = (name: string, owner?: { kind: 'team'; teamId: string }) => inTx(tx => createProjectSourceInTx(tx, retiringCreator.id, {
            serverId: 'home', requestKey: crypto.randomUUID(), name, ...(owner ? { owner } : {}),
        }));
        const personal = await create('New personal Source');
        const owner = { kind: 'team' as const, teamId: survivingTeam.id };
        const shared = await create('Team Source', owner);
        if (!personal.ok || !shared.ok) throw new Error('Could not create the Source fixtures');
        expect(await deleteAccountForErasure({ accountId: retiringCreator.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.account.findUnique({ where: { id: retiringCreator.id } })).toBeNull();
        expect(await db.projectSource.count({ where: { id: { in: [migratedSource.id, personal.source.id] } } })).toBe(0);
        const address = { serverId: 'home', sourceId: shared.source.id };
        const open = () => inTx(tx => readProjectSourceInTx(tx, administrator.id, address));
        const first = await open();
        expect(first).toMatchObject({ ok: true, source: { owner, createdByAccountId: null } });
        if (!first.ok) throw new Error(first.error);
        await expect(inTx(tx => updateProjectSourceInTx(tx, administrator.id, {
            ...address, expectedRevision: first.source.revision, patch: { name: 'Retained Team Source' },
        }))).resolves.toMatchObject({ ok: true });
        await expect(open()).resolves.toMatchObject({
            ok: true, source: { owner, name: 'Retained Team Source', revision: first.source.revision + 1 },
        });
    });

    it('admits explicit Team ownership without audience inference and rejects stale or unadmitted owner changes', async () => {
        const creator = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Workload owner' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: creator.id, role: 'owner' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'member' } });
        const owner = { kind: 'team', teamId: team.id };
        const input = { serverId: 'home', requestKey: crypto.randomUUID(), name: 'Explicit Team', repository, owner, audience: [] };
        const created = await inTx(tx => createProjectSourceInTx(tx, creator.id, input));
        expect(created).toMatchObject({ ok: true, source: { owner, audience: [] } });
        if (!created.ok) throw new Error(created.error);
        expect(await inTx(tx => createProjectSourceInTx(tx, creator.id, input))).toEqual(created);
        expect(await inTx(tx => readProjectSourceInTx(tx, member.id, { serverId: 'home', sourceId: created.source.id })))
            .toMatchObject({ ok: true, canManage: false, source: { owner } });
        expect(await inTx(tx => updateProjectSourceInTx(tx, member.id, { serverId: 'home', sourceId: created.source.id,
            expectedRevision: created.source.revision, patch: { owner: { kind: 'account', accountId: member.id } } })))
            .toEqual({ ok: false, error: 'source_access_denied' });
        const updated = await inTx(tx => updateProjectSourceInTx(tx, creator.id, { serverId: 'home', sourceId: created.source.id,
            expectedRevision: created.source.revision, patch: { name: 'Current Team' } }));
        expect(updated).toMatchObject({ ok: true });
        expect(await inTx(tx => updateProjectSourceInTx(tx, creator.id, { serverId: 'home', sourceId: created.source.id,
            expectedRevision: created.source.revision, patch: { owner: { kind: 'account', accountId: creator.id } } })))
            .toMatchObject({ ok: false, error: 'source_conflict' });
    });
});
